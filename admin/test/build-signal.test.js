import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createBuildSignal } from "../../scripts/artist-media.mjs";

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");
const quiet = (t) => t.mock.method(console, "error", () => {});
function recorder(...answers) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ workflow: url.match(/workflows\/([^/]+)\/dispatches$/)[1], body: JSON.parse(options.body), auth: options.headers.Authorization });
    const answer = answers.length ? answers.shift() : 204;
    if (answer instanceof Error) throw answer;
    return new Response(null, { status: answer });
  };
  return { calls, signal: createBuildSignal({ token: () => "t0ken", fetchImpl }) };
}

test("several changes in one request start one content build", async () => {
  const { calls, signal } = recorder();
  signal.content();
  signal.content();
  assert.equal(await signal.send(), true);
  assert.deepEqual(calls, [{ workflow: "deploy.yml", body: { ref: "main", inputs: { content_only: "true" } }, auth: "Bearer t0ken" }]);
  assert.equal(await signal.send(), false, "nothing new, nothing sent");
  assert.equal(calls.length, 1);
});

test("an artist switched on goes by way of the media policy, whatever else changed", async () => {
  const { calls, signal } = recorder();
  signal.content();
  signal.artists();
  signal.content();
  await signal.send();
  assert.deepEqual(calls.map(({ workflow, body }) => [workflow, body.inputs]), [["media-policy.yml", { rebuild: "true" }]]);
});

test("a change made while a signal is being sent is sent too", async () => {
  const calls = [];
  const signal = createBuildSignal({ token: () => "t", fetchImpl: async () => {
    calls.push(1);
    if (calls.length === 1) signal.content();
    return new Response(null, { status: 204 });
  } });
  signal.content();
  await signal.send();
  await signal.send();
  assert.equal(calls.length, 2);
});

test("a signal that cannot be sent never throws, and only passing trouble is tried again", async (t) => {
  const log = quiet(t);
  for (const [answers, expected, tries] of [
    [[new Error("timeout"), 204], true, 2], [[502, 502], false, 2], [[401], false, 1], [[422], false, 1]
  ]) {
    const { calls, signal } = recorder(...answers);
    signal.content();
    assert.equal(await signal.send(), expected);
    assert.equal(calls.length, tries);
  }
  assert.equal(log.mock.callCount(), 3);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((call) => call.arguments)), /t0ken/);
});

test("without a token nothing is sent", async () => {
  const signal = createBuildSignal({ token: () => undefined, fetchImpl: () => assert.fail("no request expected") });
  signal.content();
  assert.equal(await signal.send(), false);
});

test("the workflows take the inputs the signal sends, and nothing polls", async () => {
  const [deploy, policy] = await Promise.all([read(".github/workflows/deploy.yml"), read(".github/workflows/media-policy.yml")]);
  assert.match(deploy, /workflow_dispatch:\n    inputs:\n      content_only:/);
  assert.match(policy, /workflow_dispatch:\n    inputs:\n      rebuild:/);
  for (const workflow of [deploy, policy]) {
    const crons = [...workflow.matchAll(/- cron: "([^"]+)"/g)].map((match) => match[1]);
    assert.equal(crons.length, 1);
    assert.match(crons[0], /^\d+ \d+ \* \* \*$/, "once a day");
  }
  for (const job of ["stats-test", "admin-test", "media-job-test", "admin-deploy"]) {
    assert.match(deploy, new RegExp(`\\n  ${job}:\\n(?:    .*\\n)*?    if: github\\.event_name != 'schedule' && !inputs\\.content_only`), `${job} is skipped on content runs`);
  }
});

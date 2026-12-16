import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Runs the "Publish the homepage" step of the deployment workflow against a
// made-up CDN: `origin` is what is uploaded, `edge` what the CDN hands out.
async function publish({ stuck = "", survivesZonePurge = false } = {}) {
  const workflow = await readFile(new URL("../../.github/workflows/deploy.yml", import.meta.url), "utf8");
  const step = workflow.slice(workflow.indexOf("- name: Publish the homepage"));
  const lines = step.slice(step.indexOf("run: |\n") + 7).split("\n");
  const end = lines.findIndex((line) => line.trim() && !line.startsWith("          "));
  const script = lines.slice(0, end < 0 ? undefined : end).map((line) => line.slice(10)).join("\n");

  const root = await mkdtemp(join(tmpdir(), "publish-directory-"));
  try {
    for (const directory of ["bin", "origin", "edge", "trakks-directory/funkma", "trakks-directory/hjalmar"]) await mkdir(join(root, directory), { recursive: true });
    for (const name of new Set(script.match(/[\w-]+\.(?:png|woff2|jpg|txt|xml|webmanifest)\b/g))) {
      await writeFile(join(root, "trakks-directory", name), "same");
      await writeFile(join(root, "edge", name), "same");
    }
    for (const [page, name] of [["index.html", "index.html"], ["funkma/index.html", "funkma"], ["hjalmar/index.html", "hjalmar"]]) {
      await writeFile(join(root, "trakks-directory", page), `new ${name}`);
      await writeFile(join(root, "edge", name), `old ${name}`);
      await writeFile(join(root, "origin", name), `old ${name}`);
    }
    const stubs = {
      sleep: "exit 0",
      aws: `while [ $# -gt 0 ]; do case "$1" in --key) key=$2 ;; --body) body=$2 ;; esac; shift; done
        name=\${key#published/}; name=\${name%/index.html}; cp "$body" "$ROOT/origin/$name"; echo "upload $name" >> "$ROOT/log"`,
      curl: `out=; format=; purge=
        while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; -w) format=$2; shift ;; url=*) purge=\${1#url=} ;; https://*) url=$1 ;; esac; shift; done
        name() { n=\${1#https://trakks.org/}; n=\${n%index.html}; n=\${n%/}; echo "\${n:-index.html}"; }
        case "$url" in
          */purge) n=$(name "$purge"); [ "$n" = "$STUCK" ] || cp "$ROOT/origin/$n" "$ROOT/edge/$n" ;;
          */purgeCache) echo "zone $url" >> "$ROOT/log"; [ -n "$SURVIVES" ] || cp "$ROOT"/origin/* "$ROOT/edge/" ;;
          *) cp "$ROOT/edge/$(name "$url")" "$out"; [ "$format" != '%{http_code}' ] || printf 200 ;;
        esac`
    };
    for (const [name, body] of Object.entries(stubs)) {
      await writeFile(join(root, "bin", name), `#!/bin/bash\n${body}\n`);
      await chmod(join(root, "bin", name), 0o755);
    }
    const { code, output } = await new Promise((resolve) => execFile("bash", ["-c", script], {
      env: { PATH: `${join(root, "bin")}:${process.env.PATH}`, ROOT: root, RUNNER_TEMP: root, BUNNY_API_KEY: "test", STUCK: stuck, SURVIVES: survivesZonePurge ? "1" : "" }
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr })));
    const read = (path) => readFile(join(root, path), "utf8").catch(() => "");
    return { code, output, log: await read("log"), home: await read("edge/index.html"), hjalmar: await read("edge/hjalmar") };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("publishing uploads the artist pages and the homepage, and purges only those", async () => {
  const run = await publish();
  assert.equal(run.code, 0, run.output);
  assert.equal(run.log, "upload funkma\nupload hjalmar\nupload index.html\n");
  assert.equal(run.home, "new index.html");
});

test("an artist page stuck in the cache does not hold back the homepage, and the whole cache is purged", async () => {
  const run = await publish({ stuck: "hjalmar" });
  assert.equal(run.code, 0, run.output);
  assert.equal(run.log, "upload funkma\nupload hjalmar\nupload index.html\nzone https://api.bunny.net/pullzone/7108041/purgeCache\n");
  assert.equal(run.home, "new index.html");
  assert.equal(run.hjalmar, "new hjalmar");
});

test("a homepage stuck in the cache is freed the same way", async () => {
  const run = await publish({ stuck: "index.html" });
  assert.equal(run.code, 0, run.output);
  assert.equal(run.home, "new index.html");
});

test("publishing fails if a page is old even after the whole cache is purged", async () => {
  const run = await publish({ stuck: "hjalmar", survivesZonePurge: true });
  assert.equal(run.code, 1);
  assert.match(run.output, /::error::https:\/\/trakks\.org\/hjalmar\/ still shows its old page/);
  assert.equal(run.home, "new index.html");
});

import assert from "node:assert/strict";
import test from "node:test";
import { missingTrackResponse } from "./bunny-routing.mjs";

test("only unpublished tracks in a verified sitemap get 404 instead of origin 403", async () => {
  const origin = () => new Response("Sidan saknas", { status: 403, headers: { "X-Amz-Error-Code": "AccessDenied" } });
  const sitemap = async (artist) => {
    assert.equal(artist, "hjalmar");
    return new Response('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://trakks.org/hjalmar/</loc></url><url><loc>https://trakks.org/hjalmar/tracks/en-lat/</loc></url></urlset>');
  };
  const missing = new Request("https://trakks.org/hjalmar/tracks/saknas/");
  const result = await missingTrackResponse(missing, origin(), sitemap);
  assert.equal(result.status, 404);
  assert.equal(result.headers.get("x-amz-error-code"), null);
  assert.equal(await result.text(), "Sidan saknas");
  assert.equal(await missingTrackResponse(new Request("https://trakks.org/hjalmar/tracks/en-lat/"), origin(), sitemap), undefined);
  assert.equal(await missingTrackResponse(missing, origin(), async () => new Response("bad response")), undefined);
  assert.equal(await missingTrackResponse(missing, origin(), async () => { throw new Error("offline"); }), undefined);
});

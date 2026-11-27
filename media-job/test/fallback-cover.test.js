import test from "node:test";
import assert from "node:assert/strict";
import { generateFallbackCover } from "../src/fallback-cover.js";

test("generates a square JPEG for a short title", async () => {
  const buffer = await generateFallbackCover("Tokyo");
  assert.ok(buffer.length > 0);
  assert.equal(buffer[0], 0xff);
  assert.equal(buffer[1], 0xd8); // JPEG magic bytes
});

test("wraps long titles without throwing and stays a valid JPEG", async () => {
  const longTitle = "A Very Long Track Title That Should Wrap Nicely Across Several Lines Of Text";
  const buffer = await generateFallbackCover(longTitle);
  assert.equal(buffer[0], 0xff);
  assert.equal(buffer[1], 0xd8);
});

test("escapes XML-significant characters in the title", async () => {
  // Would throw (invalid SVG) if the title were not escaped.
  await assert.doesNotReject(generateFallbackCover(`Rock & Roll <Remix> "Special"`));
});

test("handles an empty title", async () => {
  await assert.doesNotReject(generateFallbackCover(""));
});

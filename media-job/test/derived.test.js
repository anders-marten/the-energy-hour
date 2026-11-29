import test from "node:test";
import assert from "node:assert/strict";
import {
  pickCoverColor, rgbToOklab, buildEnergyCurve, encodeEnergyCurve, buildPlaylistEntry,
  COVER_COLOR_LIGHTNESS, COVER_COLOR_MAX_CHROMA, ENERGY_RATE
} from "../src/service.js";
import { validatePlaylistEntry } from "../src/playlist-validation.js";

function pixels(...colours) {
  return Uint8Array.from(colours.flat());
}

function lightnessOf(hex) {
  const [r, g, b] = hex.match(/[0-9a-f]{2}/g).map((x) => parseInt(x, 16));
  return rgbToOklab(r, g, b);
}

test("the cover colour has the fixed lightness and capped chroma, whatever the cover", () => {
  for (const cover of [pixels([255, 0, 0]), pixels([255, 240, 120]), pixels([10, 30, 200]), pixels([20, 20, 20])]) {
    const color = pickCoverColor(cover);
    assert.match(color, /^#[0-9a-f]{6}$/);
    const lab = lightnessOf(color);
    assert.ok(Math.abs(lab.L - COVER_COLOR_LIGHTNESS) < 0.01, `${color} lightness ${lab.L}`);
    assert.ok(Math.hypot(lab.a, lab.b) <= COVER_COLOR_MAX_CHROMA + 0.01);
  }
});

test("a dark cover with a small saturated area takes that area's hue, not the black", () => {
  const black = Array.from({ length: 90 }, () => [8, 8, 12]);
  const pink = Array.from({ length: 10 }, () => [220, 60, 140]);
  const lab = lightnessOf(pickCoverColor(pixels(...black, ...pink)));
  // A pink/magenta hue: positive a (red), negative-ish b (blue).
  assert.ok(lab.a > 0.03, `a=${lab.a}`);
});

test("a colourless cover gives a near-neutral tone", () => {
  const lab = lightnessOf(pickCoverColor(pixels(...Array.from({ length: 50 }, () => [128, 128, 128]))));
  assert.ok(Math.hypot(lab.a, lab.b) < 0.03);
});

test("the energy curve has one value per 1/rate second, loud parts high and silence at zero", () => {
  const sampleRate = 8000;
  const samples = new Int16Array(sampleRate * 2);
  // First second silent, second second a loud sine.
  for (let i = sampleRate; i < samples.length; i += 1) samples[i] = Math.round(20000 * Math.sin(i / 5));
  const curve = buildEnergyCurve(samples, sampleRate);
  assert.equal(curve.length, 2 * ENERGY_RATE);
  assert.equal(curve[0], 0);
  assert.equal(curve[curve.length - 1], 255);
});

test("the encoded energy curve round-trips", () => {
  const values = Uint8Array.from([0, 10, 128, 255]);
  const decoded = JSON.parse(encodeEnergyCurve(values));
  assert.equal(decoded.version, 1);
  assert.equal(decoded.rate, ENERGY_RATE);
  assert.deepEqual([...Buffer.from(decoded.data, "base64")], [...values]);
});

test("the playlist entry carries energy and colour, and passes the schema", () => {
  const entry = buildPlaylistEntry({
    id: "t1", title: "Test", slug: "test", audio_object_key: "t1-aaaa1111.m4a",
    energy_object_key: "t1-energy-cccc3333.json", cover_color: "#4a2740",
    duration_seconds: "10", featured: false, links: {}
  }, "https://media.the-energy-hour.com");
  assert.equal(entry.energy, "https://media.the-energy-hour.com/t1-energy-cccc3333.json");
  assert.equal(entry.color, "#4a2740");
  assert.deepEqual(validatePlaylistEntry(entry), []);
  assert.notDeepEqual(validatePlaylistEntry({ ...entry, color: "red" }), []);
  assert.notDeepEqual(validatePlaylistEntry({ ...entry, energy: "https://example.com/x.json" }), []);
});

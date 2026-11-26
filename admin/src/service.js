import { createHash, randomBytes, timingSafeEqual, createHmac } from "node:crypto";

export const MAX_BODY_BYTES = 64 * 1024;

function sha(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function constantTimeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createSession(secret, email, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ email, exp: now + 8 * 60 * 60 * 1000 })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function verifySession(secret, token, now = Date.now()) {
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  if (!constantTimeEqual(signature, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return value.exp > now ? value : null;
  } catch {
    return null;
  }
}

export function validateTrack(input) {
  const title = String(input?.title || "").trim();
  const id = String(input?.id || "").trim();
  const slug = String(input?.slug || "").trim();
  if (!title || title.length > 200) throw new Error("Ogiltig titel.");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("Ogiltigt låt-ID.");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 200) throw new Error("Ogiltig slug.");
  const release = input.release && typeof input.release === "object" ? input.release : {};
  if (release.isrc && !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(release.isrc)) throw new Error("Ogiltig ISRC.");
  if (release.barcode && !/^\d{8,14}$/.test(release.barcode)) throw new Error("Ogiltigt streckkod.");
  return {
    id, title, slug,
    teaser: String(input.teaser || "").trim(),
    story: String(input.story || "").trim(),
    lyrics: String(input.lyrics || "").trim(),
    credits: String(input.credits || "").trim(),
    featured: input.featured === true,
    release
  };
}

export function randomChallengeCode() {
  const value = randomBytes(3).readUIntBE(0, 3) % 1000000;
  return String(value).padStart(6, "0");
}

export function challengeHash(code) {
  return sha(String(code));
}

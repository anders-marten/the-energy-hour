import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const HASH_PATTERN = /^scrypt\$([0-9a-f]{32})\$([0-9a-f]{64})$/;

export async function hashPassphrase(passphrase) {
  const salt = randomBytes(16);
  const key = await derive(passphrase, salt, 32, options);
  return "scrypt$" + salt.toString("hex") + "$" + key.toString("hex");
}

export function isPassphraseHash(value) {
  return typeof value === "string" && HASH_PATTERN.test(value);
}

export async function verifyPassphrase(passphrase, storedHash) {
  const parts = HASH_PATTERN.exec(storedHash || "");
  // Keep the cost comparable for unknown accounts and invalid stored hashes.
  const salt = parts ? Buffer.from(parts[1], "hex") : Buffer.alloc(16);
  const key = await derive(passphrase, salt, 32, options);
  return parts !== null && timingSafeEqual(key, Buffer.from(parts[2], "hex"));
}

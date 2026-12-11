import crypto from "crypto";
import { promisify } from "util";

/**
 * Password hashing with Node's built-in scrypt (no extra packages).
 * Stored format: scrypt$<salt hex>$<hash hex>
 */

const KEY_LENGTH = 64;
const scryptAsync = promisify(crypto.scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number
) => Promise<Buffer>;

export const MIN_STUDENT_PASSWORD_LENGTH = 6;
export const MAX_PASSWORD_LENGTH = 128;

export function isPasswordHash(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith("scrypt$");
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/** Same as hashPassword, but runs on the libuv threadpool (used for bulk migration). */
export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scryptAsync(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  if (expected.length !== KEY_LENGTH) return false;
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), KEY_LENGTH);
  return crypto.timingSafeEqual(actual, expected);
}

/** Constant-time comparison of two plain strings (used only for legacy plain-text values). */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}

// Burn the same CPU time as a real check so unknown emails can't be told apart by timing.
const DUMMY_HASH = hashPassword("dummy-password-for-timing");
export function burnPasswordCheck(password: string): void {
  verifyPassword(password, DUMMY_HASH);
}

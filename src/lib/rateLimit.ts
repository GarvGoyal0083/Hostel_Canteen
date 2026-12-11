import { NextRequest, NextResponse } from "next/server";

/**
 * In-memory login throttle. On Vercel each server instance keeps its own counters,
 * so this is best-effort: it still makes password guessing far slower.
 */

const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const MAX_KEYS = 10_000;

interface Entry {
  failures: number;
  firstFailureAt: number;
  lockedUntil: number;
}

const entries = new Map<string, Entry>();

function prune(now: number) {
  if (entries.size < MAX_KEYS) return;
  for (const [key, e] of entries) {
    if (e.lockedUntil < now && now - e.firstFailureAt > WINDOW_MS) entries.delete(key);
  }
  // Still too many (e.g. a flood of unique keys): drop the oldest half.
  if (entries.size >= MAX_KEYS) {
    const keys = [...entries.keys()].slice(0, Math.floor(MAX_KEYS / 2));
    for (const k of keys) entries.delete(k);
  }
}

export function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "unknown";
}

/** Keys checked for one login attempt: per IP+account, and a looser per-IP key. */
export function loginKeys(scope: string, req: NextRequest, account: string): string[] {
  const ip = getClientIp(req);
  return [`${scope}:${ip}:${account.trim().toLowerCase()}`, `${scope}:${ip}`];
}

function limitFor(key: string): number {
  // The IP-only key allows more attempts so several students on one hostel network are not blocked together.
  return key.split(":").length === 2 ? MAX_FAILURES * 4 : MAX_FAILURES;
}

/** Seconds until the caller may retry, or 0 if not locked. */
export function lockedForSeconds(keys: string[]): number {
  const now = Date.now();
  let wait = 0;
  for (const key of keys) {
    const e = entries.get(key);
    if (e && e.lockedUntil > now) wait = Math.max(wait, Math.ceil((e.lockedUntil - now) / 1000));
  }
  return wait;
}

export function recordLoginFailure(keys: string[]): void {
  const now = Date.now();
  prune(now);
  for (const key of keys) {
    let e = entries.get(key);
    if (!e || now - e.firstFailureAt > WINDOW_MS) {
      e = { failures: 0, firstFailureAt: now, lockedUntil: 0 };
    }
    e.failures += 1;
    if (e.failures >= limitFor(key)) {
      e.lockedUntil = now + LOCK_MS;
      e.failures = 0;
      e.firstFailureAt = now;
    }
    entries.set(key, e);
  }
}

export function recordLoginSuccess(keys: string[]): void {
  // Only clear the account-specific key; the IP-wide counter keeps running.
  entries.delete(keys[0]);
}

export function tooManyAttemptsResponse(seconds: number): NextResponse {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return NextResponse.json(
    { error: `Too many failed login attempts. Please try again in ${minutes} minute(s).` },
    { status: 429, headers: { "Retry-After": String(seconds) } }
  );
}

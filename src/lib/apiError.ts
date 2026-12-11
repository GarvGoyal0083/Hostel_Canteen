import { NextResponse } from "next/server";

/**
 * Turns a caught error into a message that is safe to show the user.
 * Validation errors thrown by our own code (plain `Error` with a readable message) pass through;
 * anything that looks like a database, network, filesystem or parser error is logged on the
 * server and replaced by the fallback text.
 */

const INTERNAL_PATTERNS = [
  /\bER_[A-Z_]+\b/, // MySQL error codes
  /\bE[A-Z]{3,}\b/, // ECONNREFUSED, ETIMEDOUT, ENOENT ...
  /sql|mysql|supabase|postgres|syntax|socket|timeout|connect|handshake/i,
  /unexpected token|JSON|is not a function|undefined|null|cannot read/i,
  /[\\/][\w.-]+[\\/]/, // file paths
];

function isInternal(err: unknown): boolean {
  if (!(err instanceof Error)) return true;
  if (err.name !== "Error") return true; // TypeError, SyntaxError, RangeError ...
  const anyErr = err as Error & { code?: unknown; errno?: unknown; sqlMessage?: unknown };
  if (anyErr.code !== undefined || anyErr.errno !== undefined || anyErr.sqlMessage !== undefined) {
    return true;
  }
  if (!err.message || err.message.length > 300) return true;
  return INTERNAL_PATTERNS.some((re) => re.test(err.message));
}

export function safeErrorMessage(err: unknown, fallback: string): string {
  if (isInternal(err)) {
    console.error("[api]", err);
    return fallback;
  }
  return (err as Error).message;
}

export function errorResponse(err: unknown, fallback: string, status = 400): NextResponse {
  const internal = isInternal(err);
  return NextResponse.json(
    { error: safeErrorMessage(err, fallback) },
    { status: internal && status < 500 ? 500 : status }
  );
}

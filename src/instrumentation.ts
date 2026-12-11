/**
 * Runs once when the Next.js server starts. Refuse to start without the session secret,
 * so sessions can never be signed with a guessable fallback.
 */
export function register() {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (!process.env.SESSION_SECRET || !process.env.SESSION_SECRET.trim()) {
    throw new Error(
      "SESSION_SECRET environment variable is missing. Set it in .env.local (dev) or Vercel env vars before starting the app."
    );
  }
}

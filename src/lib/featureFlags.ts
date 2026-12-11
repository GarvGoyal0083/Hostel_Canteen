/**
 * Server-side feature switches. Read at request time, so changing a Vercel env var
 * takes effect on the next deployment without code changes.
 */

/** Student self-service portal (login, register, passbook, ordering). Default: OFF. */
export function isStudentPortalEnabled(): boolean {
  return (process.env.STUDENT_PORTAL_ENABLED || "").trim().toLowerCase() === "true";
}

export const STUDENT_PORTAL_DISABLED_MESSAGE = "Student portal is disabled";

import { NextRequest, NextResponse } from "next/server";
import { AdminUser } from "@/types/pos";
import {
  adminSessionCookieOptions,
  getAuthenticatedUser,
  SESSION_COOKIE_NAME,
  signSessionToken,
  stripSecrets,
} from "@/lib/auth";
import {
  burnPasswordCheck,
  isPasswordHash,
  MAX_PASSWORD_LENGTH,
  timingSafeStringEqual,
  verifyPassword,
} from "@/lib/password";
import { errorResponse } from "@/lib/apiError";
import { isStudentPortalEnabled } from "@/lib/featureFlags";
import {
  lockedForSeconds,
  loginKeys,
  recordLoginFailure,
  recordLoginSuccess,
  tooManyAttemptsResponse,
} from "@/lib/rateLimit";
import { isAdminEmail } from "@/lib/roles";
import {
  ensureDatabaseSync,
  findStoredUserByEmail,
  getCloudPersistenceStatus,
  getLastSyncError,
  readDatabase,
  withTransactionLock,
  writeDatabase,
} from "@/lib/db/store";
import { createSupabaseServerClient, isSupabaseConfigured } from "@/lib/supabase/server";

/**
 * Checks an admin password against env config. Prefers ADMIN_*_PASSWORD_HASH (scrypt, from
 * scripts/hash-password.mjs); falls back to the plain ADMIN_*_PASSWORD var until it is replaced.
 */
function checkAdminPassword(
  password: string,
  config: { passwordHash: string | undefined; password: string | undefined }
): boolean {
  if (config.passwordHash && isPasswordHash(config.passwordHash.trim())) {
    return verifyPassword(password, config.passwordHash.trim());
  }
  burnPasswordCheck(password); // keep timing similar to the hashed path
  if (config.password) return timingSafeStringEqual(password, config.password);
  return false;
}

export async function GET() {
  const admin = await getAuthenticatedUser();
  const isExecutive = admin?.role === "sales_executive";
  if (admin) {
    if (admin.email.toLowerCase() === "nidhishmathur2007@gmail.com") {
      admin.full_name = "Nidhish Mathur (Founder)";
    } else if (admin.email.toLowerCase() === "garvgoyal927@gmail.com") {
      admin.full_name = "Garv Goyal (Co-Founder)";
    }
  }
  const db = await ensureDatabaseSync();
  return NextResponse.json({
    authenticated: Boolean(admin),
    admin,
    supabase_configured: isSupabaseConfigured(),
    supabase_cloud_synced: getCloudPersistenceStatus(),
    // Raw sync errors can contain DB details: only admins see them
    supabase_sync_error: admin && !isExecutive ? getLastSyncError() : null,
    environment_mode: db.meta.environment_mode,
    student_portal_enabled: isStudentPortalEnabled(),
    // Sales executives only ever see their own session; no team or student lists here
    available_admins: admin && !isExecutive
      ? db.users
          .filter((u) => u.is_active)
          .map((u) => {
            let fullName = u.full_name;
            if (u.email.toLowerCase() === "nidhishmathur2007@gmail.com") {
              fullName = "Nidhish Mathur (Founder)";
            } else if (u.email.toLowerCase() === "garvgoyal927@gmail.com") {
              fullName = "Garv Goyal (Co-Founder)";
            }
            return { email: u.email, full_name: fullName, role: u.role };
          })
      : [],
    available_customers: admin && !isExecutive
      ? db.customers
          .filter((c) => c.is_active)
          .map((c) => ({
            id: c.id,
            name: c.name,
            room_number: c.room_number,
            outstanding_dues: c.outstanding_dues,
          }))
      : [],
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required." },
        { status: 400 }
      );
    }
    if (email.length > 254 || password.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 400 });
    }

    // Rate limiting: block repeated wrong passwords per IP+email (and per IP overall).
    const rateKeys = loginKeys("admin-login", req, email);
    const wait = lockedForSeconds(rateKeys);
    if (wait > 0) return tooManyAttemptsResponse(wait);

    // 1. If Supabase Auth is configured, attempt Supabase signInWithPassword first
    if (isSupabaseConfigured()) {
      const supabase = await createSupabaseServerClient();
      if (supabase) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (!error && data.user) {
          // Only the two admin emails become admins; a stored active sales executive keeps
          // their stored role; any other Supabase user is not accepted.
          const supabaseEmail = (data.user.email || email).toLowerCase();
          let sessionUser: AdminUser | null = null;
          if (isAdminEmail(supabaseEmail)) {
            sessionUser = {
              id: data.user.id,
              email: supabaseEmail,
              full_name:
                (data.user.user_metadata?.full_name as string) ||
                email.split("@")[0] ||
                "Canteen Admin",
              role: "admin",
              is_active: true,
              created_at: data.user.created_at || new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
          } else {
            await ensureDatabaseSync();
            const stored = findStoredUserByEmail(supabaseEmail);
            if (stored && stored.is_active && stored.role === "sales_executive") {
              sessionUser = stripSecrets(stored);
            }
          }
          if (sessionUser) {
            recordLoginSuccess(rateKeys);
            const token = signSessionToken(sessionUser);
            const res = NextResponse.json({ authenticated: true, admin: sessionUser });
            res.cookies.set(SESSION_COOKIE_NAME, token, adminSessionCookieOptions());
            return res;
          }
          // Not an admin or an executive: fall through to the checks below, which reject.
        }
      }
    }

    // 2. Specific Authorized Admin Credentials Verification
    const AUTHORIZED_ADMINS: Record<
      string,
      {
        name: string;
        password: string | undefined;
        passwordHash: string | undefined;
        role: "admin" | "manager";
      }
    > = {
      "nidhishmathur2007@gmail.com": {
        name: "Nidhish Mathur (Founder)",
        password: process.env.ADMIN_NIDHISH_PASSWORD,
        passwordHash: process.env.ADMIN_NIDHISH_PASSWORD_HASH,
        role: "admin",
      },
      "garvgoyal927@gmail.com": {
        name: "Garv Goyal (Co-Founder)",
        password: process.env.ADMIN_GARV_PASSWORD,
        passwordHash: process.env.ADMIN_GARV_PASSWORD_HASH,
        role: "admin",
      },
    };

    const authConfig = AUTHORIZED_ADMINS[email];

    // 3. Sales Executives: stored in db.users with a scrypt password hash
    if (!authConfig) {
      await ensureDatabaseSync();
      const stored = findStoredUserByEmail(email);
      if (
        stored &&
        stored.role === "sales_executive" &&
        !isAdminEmail(stored.email) &&
        verifyPassword(password, stored.password_hash)
      ) {
        recordLoginSuccess(rateKeys);
        if (!stored.is_active) {
          return NextResponse.json(
            { error: "This account has been deactivated. Please contact an admin." },
            { status: 403 }
          );
        }
        await withTransactionLock(() => {
          const currentDb = readDatabase();
          currentDb.audit_logs.unshift({
            id: `aud-${Date.now()}`,
            entity_type: "AUTH",
            entity_id: stored.id,
            action: "EXECUTIVE_LOGIN",
            summary: `Sales Executive "${stored.full_name}" (${stored.email}) signed in.`,
            performed_by: stored.full_name,
            created_at: new Date().toISOString(),
          });
          writeDatabase(currentDb);
        });
        const executive = stripSecrets(stored);
        const execToken = signSessionToken(executive);
        const execRes = NextResponse.json({ authenticated: true, admin: executive });
        execRes.cookies.set(SESSION_COOKIE_NAME, execToken, adminSessionCookieOptions());
        return execRes;
      }
      if (!stored || stored.role !== "sales_executive") burnPasswordCheck(password);
      recordLoginFailure(rateKeys);
      return NextResponse.json(
        { error: "Invalid email or password. Access restricted to authorized canteen staff." },
        { status: 401 }
      );
    }

    if (!authConfig) {
      return NextResponse.json(
        {
          error:
            "Invalid admin email address. Access restricted to authorized canteen administrators.",
        },
        { status: 401 }
      );
    }

    if (!checkAdminPassword(password, authConfig)) {
      recordLoginFailure(rateKeys);
      return NextResponse.json(
        { error: "Invalid email or password. Access restricted to authorized canteen staff." },
        { status: 401 }
      );
    }
    recordLoginSuccess(rateKeys);

    const db = await ensureDatabaseSync();
    let matchingUser = db.users.find(
      (u) => u.email.toLowerCase() === email && u.is_active
    );

    if (!matchingUser) {
      matchingUser = {
        id: `admin-${email.split("@")[0]}`,
        email,
        full_name: authConfig.name,
        role: authConfig.role,
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      await withTransactionLock(() => {
        const currentDb = readDatabase();
        if (!currentDb.users.some((u) => u.email.toLowerCase() === email)) {
          currentDb.users.push(matchingUser!);
          writeDatabase(currentDb);
        }
      });
    } else if (matchingUser.full_name !== authConfig.name) {
      matchingUser.full_name = authConfig.name;
      await withTransactionLock(() => {
        const currentDb = readDatabase();
        const userInDb = currentDb.users.find(
          (u) => u.email.toLowerCase() === email
        );
        if (userInDb) {
          userInDb.full_name = authConfig.name;
          writeDatabase(currentDb);
        }
      });
    }

    await withTransactionLock(() => {
      const currentDb = readDatabase();
      currentDb.audit_logs.unshift({
        id: `aud-${Date.now()}`,
        entity_type: "AUTH",
        entity_id: matchingUser.id,
        action: "ADMIN_LOGIN",
        summary: `Admin "${matchingUser.full_name}" (${matchingUser.email}) signed in.`,
        performed_by: matchingUser.full_name,
        created_at: new Date().toISOString(),
      });
      writeDatabase(currentDb);
    });

    const token = signSessionToken(matchingUser);
    const res = NextResponse.json({
      authenticated: true,
      admin: matchingUser,
    });
    res.cookies.set(SESSION_COOKIE_NAME, token, adminSessionCookieOptions());
    return res;
  } catch (err) {
    return errorResponse(err, "Login failed. Please try again.", 500);
  }
}

export async function DELETE() {
  if (isSupabaseConfigured()) {
    try {
      const supabase = await createSupabaseServerClient();
      await supabase?.auth.signOut();
    } catch {
      // ignore
    }
  }
  const res = NextResponse.json({ authenticated: false });
  res.cookies.delete(SESSION_COOKIE_NAME);
  return res;
}

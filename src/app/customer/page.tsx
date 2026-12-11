import Link from "next/link";
import { isStudentPortalEnabled } from "@/lib/featureFlags";
import CustomerPortalClient from "./CustomerPortalClient";

// Evaluate the STUDENT_PORTAL_ENABLED switch on every request, not once at build time.
export const dynamic = "force-dynamic";

export default function CustomerPortalPage() {
  if (!isStudentPortalEnabled()) {
    return (
      <main className="min-h-screen flex items-center justify-center bg-[#F1F5F9] dark:bg-[#0B0F19] px-6">
        <div className="max-w-md w-full text-center rounded-2xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 shadow-sm p-8">
          <h1 className="text-xl font-bold text-[#0F172A] dark:text-slate-100">
            Student portal coming soon
          </h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Online passbook and ordering are not available yet. Please visit the canteen counter.
          </p>
          <Link
            href="/login"
            className="mt-6 inline-block text-xs font-semibold text-[#2563EB] hover:underline"
          >
            Staff login
          </Link>
        </div>
      </main>
    );
  }
  return <CustomerPortalClient />;
}

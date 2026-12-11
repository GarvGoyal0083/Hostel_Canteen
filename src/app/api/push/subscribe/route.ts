import { NextRequest, NextResponse } from "next/server";
import { savePushSubscription, ensureDatabaseSync, getActiveCustomer } from "@/lib/db/store";
import { getAuthenticatedAdmin, getAuthenticatedStudentId } from "@/lib/auth";
import { errorResponse } from "@/lib/apiError";
import { parsePushSubscription } from "@/lib/push/validate";

export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSync();
    const body = await req.json();
    const subscription = parsePushSubscription(body.subscription);

    if (!subscription) {
      return NextResponse.json(
        { error: "Invalid subscription payload. Endpoint and keys are required." },
        { status: 400 }
      );
    }

    const wantsStaff = body.role === "staff" || body.role === "admin";
    const admin = await getAuthenticatedAdmin();

    // Staff/admin alerts carry order details: only a logged-in admin-panel user may subscribe.
    if (wantsStaff && !admin) {
      return NextResponse.json(
        { error: "Admin login required to enable staff notifications." },
        { status: 401 }
      );
    }

    // A student device is linked to the logged-in student only (never to an id from the body).
    let customerId: string | null = null;
    let userName: string | null = null;
    if (wantsStaff) {
      userName = admin!.full_name;
    } else {
      const studentId = await getAuthenticatedStudentId();
      const student = studentId ? getActiveCustomer(studentId) : null;
      customerId = student?.id ?? null;
      userName = student?.name ?? null;
    }

    const record = await savePushSubscription({
      endpoint: subscription.endpoint,
      keys: subscription.keys,
      role: wantsStaff ? (body.role as "staff" | "admin") : "customer",
      customer_id: customerId,
      user_name: userName,
      user_agent: req.headers.get("user-agent")?.slice(0, 300) || undefined,
    });

    return NextResponse.json({
      success: true,
      subscription: { id: record.id, role: record.role },
      message: "Push notifications successfully enabled on this device.",
    });
  } catch (err: unknown) {
    return errorResponse(err, "Could not enable push notifications.", 500);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { savePushSubscription, ensureDatabaseSync, getActiveCustomer } from "@/lib/db/store";
import { getAuthenticatedStudentId } from "@/lib/auth";
import { errorResponse } from "@/lib/apiError";

export async function POST(req: NextRequest) {
  try {
    const studentId = await getAuthenticatedStudentId();
    if (!studentId) {
      return NextResponse.json(
        { error: "Please sign in to the student portal first." },
        { status: 401 }
      );
    }

    await ensureDatabaseSync();
    const body = await req.json();
    const { token } = body;

    if (!token || typeof token !== "string" || token.length > 4096) {
      return NextResponse.json({ error: "FCM token string is required." }, { status: 400 });
    }

    const student = getActiveCustomer(studentId);
    if (!student) {
      return NextResponse.json({ error: "Student account not found." }, { status: 401 });
    }

    // The device is linked to the logged-in student (never to an id sent by the browser).
    await savePushSubscription({
      endpoint: `fcm:${token}`,
      keys: {
        p256dh: "fcm",
        auth: "fcm",
      },
      role: "customer",
      customer_id: student.id,
      user_name: student.name,
      user_agent: req.headers.get("user-agent")?.slice(0, 300) || undefined,
    });

    return NextResponse.json({
      success: true,
      message: "FCM device registration token registered successfully.",
    });
  } catch (err: unknown) {
    return errorResponse(err, "Could not register this device for notifications.", 500);
  }
}

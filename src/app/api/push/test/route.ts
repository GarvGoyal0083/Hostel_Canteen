import { NextRequest, NextResponse } from "next/server";
import { sendPushToSubscription } from "@/lib/push/webPush";
import { ensureDatabaseSync, recordPushNotificationHistory } from "@/lib/db/store";
import { getAuthenticatedAdmin, getAuthenticatedStudentId } from "@/lib/auth";
import { errorResponse } from "@/lib/apiError";
import { parsePushSubscription } from "@/lib/push/validate";

export async function POST(req: NextRequest) {
  // Only signed-in users (admin panel or student portal) may trigger test pushes.
  const admin = await getAuthenticatedAdmin();
  if (!admin && !(await getAuthenticatedStudentId())) {
    return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
  }

  try {
    await ensureDatabaseSync();
    const body = await req.json();
    const subscription = parsePushSubscription(body.subscription);

    if (!subscription) {
      return NextResponse.json(
        { error: "Valid subscription object required for test notification." },
        { status: 400 }
      );
    }

    const title = "🔔 Hostel Canteen Alert Test";
    const notifBody =
      "Web Push Notifications are working perfectly! You will receive live alerts for orders.";
    const tag = `test-${Date.now()}`;

    const result = await sendPushToSubscription(
      {
        id: "test",
        endpoint: subscription.endpoint,
        keys: subscription.keys,
        role: "staff",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        title,
        body: notifBody,
        icon: "/logo.svg",
        badge: "/logo.svg",
        url: "/",
        tag,
      }
    );

    if (result.success) {
      // The shared history feed is the staff bell: only record tests sent from the admin panel.
      const historyItem = !admin ? null : await recordPushNotificationHistory({
        title,
        body: notifBody,
        url: "/",
        tag,
        sent_count: 1,
      }).catch(() => null);

      return NextResponse.json({
        success: true,
        message: "Test push notification delivered successfully!",
        notification: historyItem,
      });
    } else {
      return NextResponse.json(
        {
          success: false,
          error: "Failed to deliver test notification.",
        },
        { status: 502 }
      );
    }
  } catch (err: unknown) {
    return errorResponse(err, "Failed to send test notification.", 500);
  }
}

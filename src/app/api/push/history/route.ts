import { NextResponse } from "next/server";
import { requireAdminAuth } from "@/lib/auth";
import { errorResponse } from "@/lib/apiError";
import {
  ensureDatabaseSync,
  listPushNotificationHistory,
  clearPushNotificationHistory,
} from "@/lib/db/store";

// Staff notification feed (contains order details): admin panel only.
export async function GET() {
  const auth = await requireAdminAuth();
  if (!auth.authorized) return auth.response;
  try {
    await ensureDatabaseSync();
    const notifications = listPushNotificationHistory(5);
    return NextResponse.json({ notifications });
  } catch (err: unknown) {
    return errorResponse(err, "Failed to load notification history", 500);
  }
}

export async function DELETE() {
  const auth = await requireAdminAuth();
  if (!auth.authorized) return auth.response;
  try {
    await clearPushNotificationHistory();
    return NextResponse.json({
      success: true,
      notifications: [],
      message: "All notifications cleared.",
    });
  } catch (err: unknown) {
    return errorResponse(err, "Failed to clear notifications", 500);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { removePushSubscription, ensureDatabaseSync } from "@/lib/db/store";
import { errorResponse } from "@/lib/apiError";

// Public on purpose: removing a device needs its secret endpoint URL, which only that browser knows.
export async function POST(req: NextRequest) {
  try {
    await ensureDatabaseSync();
    const body = await req.json();
    const { endpoint } = body;

    if (!endpoint || typeof endpoint !== "string" || endpoint.length > 1000) {
      return NextResponse.json(
        { error: "Endpoint string is required to unsubscribe." },
        { status: 400 }
      );
    }

    const removed = await removePushSubscription(endpoint);
    return NextResponse.json({
      success: true,
      removed,
      message: "Push notifications turned off for this device.",
    });
  } catch (err: unknown) {
    return errorResponse(err, "Could not turn off push notifications.", 500);
  }
}

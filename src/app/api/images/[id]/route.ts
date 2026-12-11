import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/apiError";
import { getProductImage } from "@/lib/images/store";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!id) {
      return NextResponse.json({ error: "Missing image ID" }, { status: 400 });
    }

    const cleanId = id.replace(/[^a-zA-Z0-9_-]/g, "");
    const img = await getProductImage(cleanId);

    if (!img) {
      return NextResponse.json({ error: "Image not found" }, { status: 404 });
    }

    return new NextResponse(new Uint8Array(img.buffer), {
      status: 200,
      headers: {
        "Content-Type": img.mime,
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-Length": img.buffer.length.toString(),
      },
    });
  } catch (err) {
    return errorResponse(err, "Failed to serve image", 500);
  }
}

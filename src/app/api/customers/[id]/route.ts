import { NextRequest, NextResponse } from "next/server";
import { errorResponse } from "@/lib/apiError";
import { requireAdminAuth } from "@/lib/auth";
import {
  deleteCustomer,
  getCustomerDetailsWithLedger,
  updateCustomer,
} from "@/lib/db/store";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminAuth();
  if (!auth.authorized) return auth.response;

  try {
    const { id } = await context.params;
    const details = getCustomerDetailsWithLedger(id);
    return NextResponse.json(details);
  } catch (err) {
    return errorResponse(err, "Customer not found.", 404);
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminAuth();
  if (!auth.authorized) return auth.response;

  try {
    const { id } = await context.params;
    const body = await req.json();
    const customer = await updateCustomer(id, body, auth.admin.full_name);
    return NextResponse.json({ customer });
  } catch (err) {
    return errorResponse(err, "Failed to update customer.", 400);
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminAuth();
  if (!auth.authorized) return auth.response;

  try {
    const { id } = await context.params;
    await deleteCustomer(id, auth.admin.full_name);
    return NextResponse.json({ success: true });
  } catch (err) {
    return errorResponse(err, "Failed to delete student.", 400);
  }
}

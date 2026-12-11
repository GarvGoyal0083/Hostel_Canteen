import { NextRequest, NextResponse } from "next/server";
import {
  createCustomer,
  createSaleTransaction,
  DELIVERY_PRODUCT_ID,
  ensureDatabaseSync,
  getActiveCustomer,
  getCanteenStatus,
  getCustomerDetailsWithLedger,
  listCustomers,
  listProducts,
  savePushSubscription,
  verifyStudentLogin,
} from "@/lib/db/store";
import {
  getAuthenticatedAdmin,
  getAuthenticatedStudentId,
  signStudentSessionToken,
  STUDENT_SESSION_COOKIE_NAME,
  studentSessionCookieOptions,
} from "@/lib/auth";
import { errorResponse } from "@/lib/apiError";
import { isStudentPortalEnabled, STUDENT_PORTAL_DISABLED_MESSAGE } from "@/lib/featureFlags";
import { MAX_PASSWORD_LENGTH, MIN_STUDENT_PASSWORD_LENGTH } from "@/lib/password";
import {
  getClientIp,
  lockedForSeconds,
  loginKeys,
  recordLoginFailure,
  recordLoginSuccess,
  tooManyAttemptsResponse,
} from "@/lib/rateLimit";
import { PaymentMethod, PaymentStatus } from "@/types/pos";
import {
  notifyCustomerOfOrderPlaced,
  notifyStaffOfNewOrder,
} from "@/lib/push/webPush";

function normalizePhone(p?: string | null): string {
  if (!p) return "";
  const digits = p.replace(/[^0-9]/g, "");
  // Take last 10 digits for consistent mobile number comparison
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

const MAX_ORDER_LINES = 50;
const MAX_LINE_QUANTITY = 50;
const ALLOWED_PORTAL_PAYMENT_METHODS = ["Cash", "UPI", "Unpaid"];

function clip(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

/**
 * Which student this request may act for: the logged-in student (from the signed cookie),
 * or, for an admin previewing the portal, the requested student.
 */
async function resolveAllowedCustomerId(requestedId: string | null): Promise<string | null> {
  const studentId = await getAuthenticatedStudentId();
  if (studentId) {
    if (!requestedId || requestedId === studentId) return studentId;
  }
  if (requestedId && (await getAuthenticatedAdmin())) return requestedId;
  return null;
}

function portalDisabledResponse(): NextResponse {
  return NextResponse.json({ error: STUDENT_PORTAL_DISABLED_MESSAGE }, { status: 403 });
}

/** When the portal is off, only admin-panel users (admin preview) may use this API. */
async function blockedWhilePortalDisabled(): Promise<boolean> {
  if (isStudentPortalEnabled()) return false;
  return !(await getAuthenticatedAdmin());
}

function withStudentSession(res: NextResponse, customerId: string): NextResponse {
  res.cookies.set(
    STUDENT_SESSION_COOKIE_NAME,
    signStudentSessionToken(customerId),
    studentSessionCookieOptions()
  );
  return res;
}

export async function GET(req: NextRequest) {
  if (await blockedWhilePortalDisabled()) return portalDisabledResponse();
  try {
    await ensureDatabaseSync();
    const { searchParams } = new URL(req.url);
    const requestedId = searchParams.get("customerId");
    const customerId = requestedId ? await resolveAllowedCustomerId(requestedId) : null;
    if (requestedId && !customerId) {
      return NextResponse.json(
        { error: "Please sign in to view your student passbook." },
        { status: 401 }
      );
    }

    // Public-safe product catalog (hides private purchase_price & unit profit margin)
    const activeProducts = listProducts({ includeInactive: false })
      .filter((p) => p.id !== DELIVERY_PRODUCT_ID)
      .map((p) => ({
      id: p.id,
      name: p.name,
      sku: p.sku,
      category: p.category,
      image_url: p.image_url,
      selling_price: p.selling_price,
      stock_quantity: p.stock_quantity,
      min_stock_level: p.min_stock_level,
      expiry_date: p.expiry_date,
      is_active: p.is_active,
    }));

    if (customerId) {
      const details = getCustomerDetailsWithLedger(customerId);
      // Sanitize sale items so internal purchase cost/profit are not exposed to students
      const safeSales = details.sales.map((s) => ({
        ...s,
        cogs_amount: 0,
        estimated_gross_profit: 0,
        items: s.items.map((item) => ({
          ...item,
          purchase_price_at_sale: 0,
          line_cogs: 0,
          line_profit: 0,
        })),
      }));

      return NextResponse.json({
        products: activeProducts,
        customer_profile: details.customer,
        sales: safeSales,
        payments: details.payments,
        ledger: details.ledger,
        canteen_status: getCanteenStatus(),
      });
    }

    return NextResponse.json({
      products: activeProducts,
      canteen_status: getCanteenStatus(),
    });
  } catch (err) {
    return errorResponse(err, "Failed to load customer portal data.");
  }
}

export async function POST(req: NextRequest) {
  if (await blockedWhilePortalDisabled()) return portalDisabledResponse();
  try {
    await ensureDatabaseSync();
    const body = await req.json();
    const action = clip(body.action || "login", 20).toLowerCase();
    const name = clip(body.name, 80);
    const roomNumber = clip(body.room_number, 20);
    const phone = clip(body.phone || body.mobile, 20);
    const password = String(body.password ?? "").trim();
    const mobileDigits = normalizePhone(phone);

    if (password.length > MAX_PASSWORD_LENGTH) {
      return NextResponse.json({ error: "Password is too long." }, { status: 400 });
    }

    // =========================================================================
    // ACTION: PLACE STUDENT ORDER (Self-Service with Room Delivery option)
    // =========================================================================
    if (action === "order") {
      const customerId = await resolveAllowedCustomerId(
        clip(body.customer_id, 64) || null
      );
      const rawItems: unknown[] = Array.isArray(body.items) ? body.items : [];
      const roomDelivery = Boolean(body.room_delivery);
      const deliveryRoom = roomNumber;
      const deliveryNotes = clip(body.notes, 300);
      const paymentMethod = clip(body.payment_method || "Unpaid", 20);
      const upiRef = clip(body.upi_reference, 64);

      if (!customerId || !getActiveCustomer(customerId)) {
        return NextResponse.json(
          { error: "Please log in with your name or room to place an order." },
          { status: 401 }
        );
      }

      if (!ALLOWED_PORTAL_PAYMENT_METHODS.includes(paymentMethod)) {
        return NextResponse.json({ error: "Invalid payment method." }, { status: 400 });
      }

      if (rawItems.length > MAX_ORDER_LINES) {
        return NextResponse.json({ error: "Too many items in one order." }, { status: 400 });
      }

      const items: Array<{ product_id: string; quantity: number }> = [];
      for (const raw of rawItems) {
        const item = raw as { product_id?: unknown; quantity?: unknown };
        const productId = typeof item?.product_id === "string" ? item.product_id.trim() : "";
        const qty = Math.floor(Number(item?.quantity));
        if (!productId || productId.length > 64 || productId === DELIVERY_PRODUCT_ID) {
          return NextResponse.json({ error: "Invalid product in cart." }, { status: 400 });
        }
        if (!Number.isFinite(qty) || qty < 1 || qty > MAX_LINE_QUANTITY) {
          return NextResponse.json(
            { error: `Quantity must be between 1 and ${MAX_LINE_QUANTITY}.` },
            { status: 400 }
          );
        }
        items.push({ product_id: productId, quantity: qty });
      }

      if (items.length === 0) {
        return NextResponse.json(
          { error: "Your cart is empty. Please add snacks to place an order." },
          { status: 400 }
        );
      }

      if (roomDelivery && !deliveryRoom) {
        return NextResponse.json(
          { error: "Please provide your hostel room number for room delivery." },
          { status: 400 }
        );
      }

      const canteenStatus = getCanteenStatus();
      if (!canteenStatus.is_open) {
        return NextResponse.json(
          {
            error: `Canteen is currently closed (${canteenStatus.closure_reason || "Not accepting orders right now"}). Orders cannot be placed at this time.`,
          },
          { status: 400 }
        );
      }

      const saleItems = items.map((i) => ({ product_id: i.product_id, quantity: i.quantity }));

      if (roomDelivery) {
        saleItems.push({
          product_id: DELIVERY_PRODUCT_ID,
          quantity: 1,
        });
      }

      // Calculate total payable
      const dbProducts = listProducts({ includeInactive: false });
      let itemsTotal = 0;
      for (const reqItem of items) {
        const prod = dbProducts.find((p) => p.id === reqItem.product_id);
        if (prod) {
          itemsTotal += prod.selling_price * reqItem.quantity;
        }
      }
      const deliveryFee = roomDelivery ? 20 : 0;
      const totalAmount = itemsTotal + deliveryFee;

      if (paymentMethod === "Unpaid") {
        return NextResponse.json(
          {
            error:
              "Udhaar payment is not available for portal orders. Please select Cash on Delivery or UPI.",
          },
          { status: 400 }
        );
      }

      let paymentRecord: Array<{
        payment_method: PaymentMethod;
        amount_received: number;
        upi_reference?: string;
        payment_status?: PaymentStatus;
        notes?: string;
      }> = [];

      if (paymentMethod === "UPI") {
        paymentRecord = [
          {
            payment_method: "UPI",
            amount_received: totalAmount,
            upi_reference: upiRef || undefined,
            payment_status: "Paid",
            notes: "UPI payment via Student Portal",
          },
        ];
      } else {
        paymentRecord = [
          {
            payment_method: "Cash",
            amount_received: 0,
            payment_status: "Pending",
            notes: roomDelivery
              ? "Cash on delivery / pay at room door"
              : "Cash on pickup / pay at canteen counter",
          },
        ];
      }

      const saleNotes = [
        roomDelivery
          ? `[ROOM DELIVERY: Room ${deliveryRoom}]`
          : `[SELF PICKUP AT CANTEEN]`,
        deliveryNotes ? `Note: ${deliveryNotes}` : null,
      ]
        .filter(Boolean)
        .join(" | ");

      const pushSubscription = body.push_subscription;
      if (
        pushSubscription &&
        typeof pushSubscription.endpoint === "string" &&
        pushSubscription.endpoint.startsWith("https://") &&
        pushSubscription.endpoint.length <= 1000 &&
        pushSubscription.keys &&
        typeof pushSubscription.keys.p256dh === "string" &&
        typeof pushSubscription.keys.auth === "string"
      ) {
        savePushSubscription({
          endpoint: pushSubscription.endpoint,
          keys: {
            p256dh: pushSubscription.keys.p256dh,
            auth: pushSubscription.keys.auth,
          },
          role: "customer",
          customer_id: customerId,
          user_agent: req.headers.get("user-agent") || undefined,
        }).catch((err) => console.warn("[push] Error auto-saving subscription:", err));
      }

      const { sale } = await createSaleTransaction(
        {
          customer_id: customerId,
          items: saleItems,
          payments: paymentRecord,
          notes: saleNotes,
        },
        "Student Self-Portal",
        { id: "customer-portal" }
      );

      // 1. Immediately send order confirmation push notification to the student
      notifyCustomerOfOrderPlaced(sale, pushSubscription?.endpoint).catch((err) =>
        console.warn("[push] Failed to deliver student push notification:", err)
      );

      // 2. Trigger Web Push Notification to Canteen Staff & Admin devices
      notifyStaffOfNewOrder(sale).catch((err) =>
        console.warn("[push] Failed to deliver staff push notification:", err)
      );

      return NextResponse.json({
        success: true,
        sale,
        message: roomDelivery
          ? `Order placed successfully! Delivery to Room ${deliveryRoom} will arrive shortly.`
          : `Order placed successfully! Your snacks are ready for pickup at the canteen.`,
      });
    }

    // =========================================================================
    // ACTION: REGISTER NEW STUDENT
    // =========================================================================
    // Student login/registration are never available while the portal is off (even for admins).
    if (action !== "order" && !isStudentPortalEnabled()) return portalDisabledResponse();

    if (action === "register") {
      if (!name) {
        return NextResponse.json(
          { error: "Student full name is required." },
          { status: 400 }
        );
      }
      if (!roomNumber) {
        return NextResponse.json(
          { error: "Hostel room number is required." },
          { status: 400 }
        );
      }
      if (phone && mobileDigits.length > 0 && mobileDigits.length < 10) {
        return NextResponse.json(
          { error: "If providing a mobile number, please enter a valid 10-digit number." },
          { status: 400 }
        );
      }
      if (!password || password.length < MIN_STUDENT_PASSWORD_LENGTH) {
        return NextResponse.json(
          {
            error: `Please create a custom password (at least ${MIN_STUDENT_PASSWORD_LENGTH} characters).`,
          },
          { status: 400 }
        );
      }

      // Registration is throttled per IP as well, to stop scripted mass sign-ups.
      const regKeys = [`student-register:${getClientIp(req)}`];
      const regWait = lockedForSeconds(regKeys);
      if (regWait > 0) return tooManyAttemptsResponse(regWait);
      recordLoginFailure(regKeys);

      const customers = listCustomers();

      // Check if student with this mobile number already exists (if provided)
      if (mobileDigits && mobileDigits.length >= 10) {
        const existingPhone = customers.find(
          (c) => normalizePhone(c.phone) === mobileDigits
        );
        if (existingPhone) {
          return NextResponse.json(
            {
              error: "An account with this mobile number already exists. Please Sign In using your Name and Password.",
            },
            { status: 400 }
          );
        }
      }

      // Check if student with same Name + Room already exists
      const existingNameRoom = customers.find(
        (c) =>
          c.name.toLowerCase() === name.toLowerCase() &&
          (c.room_number || "").toLowerCase() === roomNumber.toLowerCase()
      );
      if (existingNameRoom) {
        return NextResponse.json(
          {
            error: `An account for "${name}" in Room ${roomNumber} already exists. Please Sign In with your password.`,
          },
          { status: 400 }
        );
      }

      const createdCustomer = await createCustomer(
        {
          name,
          room_number: roomNumber,
          phone: mobileDigits && mobileDigits.length >= 10 ? mobileDigits : undefined,
          password: password,
          notes: "Self-registered via Student Portal",
        },
        "Student Self-Portal"
      );

      return withStudentSession(
        NextResponse.json({ success: true, customer: createdCustomer, created: true }),
        createdCustomer.id
      );
    }

    // =========================================================================
    // ACTION: SIGN IN EXISTING STUDENT (Requires Name/Room + Custom Password)
    // =========================================================================
    if (!name && !roomNumber) {
      return NextResponse.json(
        { error: "Please enter your Name or Room Number." },
        { status: 400 }
      );
    }
    if (!password) {
      return NextResponse.json(
        { error: "Please enter your password." },
        { status: 400 }
      );
    }

    const keys = loginKeys("student-login", req, name || roomNumber);
    const wait = lockedForSeconds(keys);
    if (wait > 0) return tooManyAttemptsResponse(wait);

    // Only the student(s) matching this name / room are checked against the password.
    const verifiedCustomer = verifyStudentLogin({ name, room_number: roomNumber }, password);

    if (!verifiedCustomer) {
      recordLoginFailure(keys);
      return NextResponse.json(
        {
          error:
            "Invalid Name or Password. Please check your password or register if you are a new student.",
        },
        { status: 401 }
      );
    }

    recordLoginSuccess(keys);
    return withStudentSession(
      NextResponse.json({ success: true, customer: verifiedCustomer, created: false }),
      verifiedCustomer.id
    );
  } catch (err) {
    return errorResponse(err, "Student portal request failed.");
  }
}

/** Student sign-out: clears the portal session cookie. */
export async function DELETE() {
  const res = NextResponse.json({ success: true });
  res.cookies.delete(STUDENT_SESSION_COOKIE_NAME);
  return res;
}

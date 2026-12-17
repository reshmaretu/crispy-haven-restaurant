import { normalizeUtcTimestamp } from "./date-time.js";

function safeJson(value, fallback) {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}

const maskId = (id) => (id ? `****${String(id).slice(-4)}` : "");

export const publicPayment = (payment) => {
  if (!payment) return null;
  const { idempotencyKey, requestFingerprint, ...visible } = payment;
  return { ...visible, discountIdNumber: maskId(payment.discountIdNumber) };
};

export function toOrder(order, includePayment = false) {
  if ("id" in order && "status" in order) {
    const restaurantStatus = String(order.status || "");
    const statusMap = {
      "Awaiting Payment": "received",
      "Awaiting Kitchen": "received",
      Preparing: "preparing",
      Ready: "ready",
      Completed: "completed",
      Rejected: "rejected",
      Expired: "expired",
      Voided: "voided"
    };
    const rawPaymentStatus = String(order.payment_status || "").toLowerCase();
    const paymentStatus = rawPaymentStatus === "simulated" ? "paid" : rawPaymentStatus;
    return {
      id: order.id,
      orderType: String(order.order_type || "").toLowerCase(),
      items: (order.items || []).map((item) => ({
        sales_order_item: item.sales_order_item,
        id: item.item_code,
        name: item.item_name,
        quantity: Number(item.quantity) || 0,
        price: Number(item.rate) || 0,
        unit_price: Number(item.rate) || 0,
        subtotal: Number(item.amount) || 0
      })),
      total: Number(order.total) || 0,
      paymentStatus: paymentStatus.toLowerCase(),
      fulfillmentStatus: statusMap[restaurantStatus] || "received",
      paymentMethod: order.payment_method || null,
      salesInvoice: order.sales_invoice || null,
      ...(order.simulated
        ? {
            simulated: true,
            simulationLabel: order.simulation_label || null
          }
        : {}),
      createdAt: normalizeUtcTimestamp(order.created_at),
      paidAt: null
    };
  }

  const view = {
    id: order.ch_order_no,
    orderType: order.ch_order_type,
    items: safeJson(order.ch_items, []),
    total: Number(order.ch_total) || 0,
    paymentStatus: order.ch_payment_status || "pending",
    fulfillmentStatus: order.ch_fulfillment_status || "received",
    paymentMethod: order.ch_payment_method || null,
    createdAt: normalizeUtcTimestamp(order.ch_created_at || order.creation),
    paidAt: normalizeUtcTimestamp(order.ch_paid_at) || null
  };

  if (includePayment) view.payment = publicPayment(safeJson(order.ch_payment, null));
  return view;
}

export function toPublicStatus(order) {
  const statusCategory = {
    "Awaiting Payment": "PAYMENT",
    "Awaiting Kitchen": "PREPARING",
    Preparing: "PREPARING",
    Ready: "READY"
  }[String(order?.status || "")];
  const publicOrderRef = String(order?.public_order_ref || "").trim();
  if (!statusCategory || !publicOrderRef) return null;

  const view = toOrder(order);
  return {
    id: publicOrderRef,
    orderType: view.orderType,
    paymentStatus: String(order.payment_status || "").toLowerCase(),
    fulfillmentStatus: view.fulfillmentStatus,
    statusCategory,
    createdAt: view.createdAt
  };
}
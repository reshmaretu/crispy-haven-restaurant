import { normalizeUtcTimestamp } from "./date-time.js";

export function receiptHeader(order, payment) {
  const orderNumber = String(order.ch_order_no || order.name);
  return {
    restaurant_name: "Crispy Haven",
    branch: "Main Branch",
    date_time: normalizeUtcTimestamp(order.ch_paid_at || order.ch_created_at || order.creation),
    order_number: orderNumber,
    cashier_name: payment?.cashier || "Cashier",
    cashier_id: payment?.cashierId || payment?.cashier || ""
  };
}
/* =====================================================================
  Receipt generation
  ===================================================================== */

import { safeJson } from "./utils.js";
import { publicPayment } from "./order-view.js";
import { receiptHeader } from "./receipt-header.js";

export function buildReceipt(order, payment) {
  const id = String(order.ch_order_no || order.name);
  const items = safeJson(order.ch_items, []).map((item) => ({
    quantity: Number(item.quantity) || 0,
    item_name: item.name || item.item_name || item.id,
    unit_price: Number(item.price ?? item.unit_price) || 0,
    subtotal: (Number(item.price ?? item.unit_price) || 0) * (Number(item.quantity) || 0)
  }));
  const committed = publicPayment(payment);
  return {
    receipt_number: `R-${id}`,
    restaurant_name: "Crispy Haven",
    order_number: id,
    header: {
      ...receiptHeader(order, payment)
    },
    items,
    breakdown: {
      gross_total: committed?.grossTotal || 0,
      vat_amount: committed?.vatAmount || 0,
      vat_exempt_sales: committed?.vatExemptAmount || 0,
      senior_pwd_discount: committed?.discountAmount || 0,
      discount_type: committed?.discountType || "NONE",
      discount_id_number: committed?.discountIdNumber || "",
      net_amount_payable: committed?.netAmountPayable || 0,
      payment_type: committed?.paymentType || "",
      tendered_cash: committed?.cashTendered || 0,
      change_due: committed?.changeDue || 0
    }
  };
}

export { receiptHeader, publicPayment };

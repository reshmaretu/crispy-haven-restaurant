import { forbiddenPublicOrderField } from "./order-input.js";

export { forbiddenPublicOrderField };

export function validClientRef(value) {
  return /^[A-Za-z0-9._:-]{8,100}$/.test(String(value || ""));
}

export function validateOrderItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 50) {
    return "Invalid order.";
  }
  const wanted = new Map();
  for (const line of items) {
    const id = String(line?.id || "");
    const quantity = Number(line?.quantity);
    if (!id || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return "Invalid item in order.";
    }
    wanted.set(id, (wanted.get(id) || 0) + quantity);
  }
  return { wanted };
}

export function validateOrderType(orderType) {
  if (!["dine-in", "take-out"].includes(orderType)) {
    return "Invalid order.";
  }
  return null;
}

export function validatePaymentType(paymentType) {
  if (!["Cash", "Card", "E-Wallet", "Maya QR"].includes(paymentType)) {
    return "Choose Cash, Card, E-Wallet, or Maya QR.";
  }
  return null;
}

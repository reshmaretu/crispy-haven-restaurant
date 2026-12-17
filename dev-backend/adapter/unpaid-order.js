export function parseUnpaidOrderTtlMinutes(value, fallback = 10) {
  if (value == null || value === "") return fallback;
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes !== 10) {
    throw new Error("UNPAID_ORDER_TTL_MINUTES must be exactly 10.");
  }
  return minutes;
}

export function isUnpaidOrderExpired(order, now) {
  if (order?.custom_ch_restaurant_status !== "Awaiting Payment") return false;
  const expiresAt = Date.parse(order.custom_ch_expires_at_utc || "");
  return Number.isFinite(expiresAt) && now >= expiresAt;
}

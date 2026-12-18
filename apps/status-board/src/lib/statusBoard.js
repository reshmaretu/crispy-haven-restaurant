const FINISHED_STATES = ["completed", "cancelled"];

const PUBLIC_STATUS_MAPPING = {
  PAYMENT: { paymentStatus: "pending", fulfillmentStatus: "awaiting-payment" },
  PREPARING: { paymentStatus: "paid", fulfillmentStatus: "preparing" },
  READY: { paymentStatus: "paid", fulfillmentStatus: "ready" }
};

export function normalizePublicStatusOrders(orders) {
  if (!Array.isArray(orders)) {
    throw new TypeError("The public status response must contain an orders array.");
  }

  return orders.map((order) => {
    const status = PUBLIC_STATUS_MAPPING[order?.category];
    if (
      !status ||
      typeof order.publicOrderNumber !== "string" ||
      !/^\d+$/.test(order.publicOrderNumber) ||
      !Number.isSafeInteger(order.version) ||
      order.version < 0
    ) {
      throw new TypeError("The public status response contains an invalid order.");
    }

    return {
      id: order.publicOrderNumber,
      displayOrderNumber: order.publicOrderNumber,
      ...status,
      version: order.version
    };
  });
}

export function groupStatusOrders(orders) {
  const activeOrders = Array.isArray(orders)
    ? orders.filter((order) => !FINISHED_STATES.includes(order.fulfillmentStatus))
    : [];

  const newestFirst = (list) =>
    [...list].sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

  return {
    payment: newestFirst(activeOrders.filter((order) => order.paymentStatus === "pending")),
    preparing: newestFirst(
      activeOrders.filter((order) =>
        order.paymentStatus === "paid" && ["received", "preparing"].includes(order.fulfillmentStatus)
      )
    ),
    ready: newestFirst(
      activeOrders.filter((order) => order.paymentStatus === "paid" && order.fulfillmentStatus === "ready")
    )
  };
}

export function limitOrders(list, max) {
  const items = Array.isArray(list) ? list : [];
  if (!Number.isInteger(max) || max < 1 || items.length <= max) return { items, more: 0 };
  return { items: items.slice(0, max), more: items.length - max };
}

export function shouldShowEmptyBoard({ loading, failed, visibleColumnCount }) {
  return !loading && !failed && visibleColumnCount === 0;
}

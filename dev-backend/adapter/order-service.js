import { callCrispyHaven, listDocs } from "./erpnext.js";
import {
  demoMode,
  warehouse
} from "./config.js";
import {
  validateOrderItems,
  validateOrderType,
  validClientRef,
  validatePaymentType
} from "./validation.js";
import { withDistributedOrderLock, OrderLockBusyError, OrderLockOutcomeUnknownError } from "./payment-lock.js";
import { HttpError } from "./server-helpers.js";

export const CATEGORY_META = {
  BURGERS: { id: "burgers", label: "Burgers", icon: "🍔" },
  "CHICKEN MEALS": { id: "chicken-meals", label: "Chicken Meals", icon: "🍗" },
  "PORK MEALS": { id: "pork-meals", label: "Pork Meals", icon: "🍖" },
  "BEEF MEALS": { id: "beef-meals", label: "Beef Meals", icon: "🥩" },
  PASTAS: { id: "pastas", label: "Pastas", icon: "🍝" },
  "SIDES & SNACKS": { id: "sides-and-snacks", label: "Sides & Snacks", icon: "🍟" },
  "BEVERAGES/DRINKS": { id: "beverages-drinks", label: "Beverages/Drinks", icon: "🥤" },
  DESSERTS: { id: "desserts", label: "Desserts", icon: "🍰" }
};

let orderLockClient = null;

export function configureOrderLockRedis(redis) {
  orderLockClient = redis;
}

export async function withLock(id, callback) {
  if (!orderLockClient) throw new Error("The distributed order-lock Redis client is not configured.");
  try {
    return await withDistributedOrderLock(orderLockClient, String(id), callback);
  } catch (error) {
    if (error instanceof OrderLockBusyError || error instanceof OrderLockOutcomeUnknownError) throw new HttpError(409, error.message);
    throw error;
  }
}

export async function readMenu() {
  const fields = ["item_code", "item_name", "item_group", "standard_rate", "description", "image", "is_stock_item"];
  const filters = [
    ["item_group", "in", Object.keys(CATEGORY_META)],
    ["disabled", "=", 0],
    ["is_sales_item", "=", 1]
  ];
  const items = await listDocs("Item", {
    fields,
    filters,
    order_by: "item_group asc, item_name asc"
  });
  const [bins, prices] = await Promise.all([
    listDocs("Bin", {
      fields: ["item_code", "actual_qty", "reserved_qty"],
      filters: [["warehouse", "=", warehouse]]
    }),
    listDocs("Item Price", {
      fields: ["item_code", "price_list_rate"],
      filters: [["selling", "=", 1], ["price_list", "=", "Standard Selling"]]
    })
  ]);
  const stock = Object.fromEntries(
    bins.map((bin) => [
      bin.item_code,
      Math.max(0, Number(bin.actual_qty || 0) - Number(bin.reserved_qty || 0))
    ])
  );
  const listed = Object.fromEntries(
    prices.map((price) => [price.item_code, Number(price.price_list_rate) || 0])
  );
  const menu = [];

  for (const item of items) {
    const price = listed[item.item_code] || Number(item.standard_rate) || 0;
    if (price <= 0) continue;
    const isStockItem = item.is_stock_item === undefined
      ? true
      : Boolean(Number(item.is_stock_item));
    const quantity = isStockItem
      ? Math.max(0, Math.floor(stock[item.item_code] || 0))
      : null;
    menu.push({
      id: item.item_code,
      name: item.item_name,
      category: CATEGORY_META[item.item_group].id,
      price,
      desc: stripHtml(item.description),
      image: item.image ? `/api/v1/menu/image/${encodeURIComponent(item.item_code)}` : null,
      inStock: !isStockItem || quantity > 0,
      qtyAvailable: quantity
    });
  }

  const groups = new Set(items.map((item) => item.item_group));
  const categories = Object.entries(CATEGORY_META)
    .filter(([group]) => groups.has(group))
    .map(([, meta]) => ({ id: meta.id, label: meta.label, icon: meta.icon }));
  return { categories, menu };
}

export async function findOrder(id) {
  return callDomain("get_order", { sales_order: String(id) }, "GET");
}

async function resolveClientReferenceReplay(clientRef, wanted, orderType, tableNumber) {
  const lookup = await callDomain(
    "get_order_by_client_reference",
    { client_reference: clientRef },
    "GET"
  );
  if (!lookup?.order) return null;
  if (!sameOrderRequest(lookup.order, wanted, orderType, tableNumber)) {
    throw new HttpError(
      409,
      "The client reference was already used for a different order request.",
      {},
      "IDEMPOTENCY_CONFLICT"
    );
  }
  return toPublicOrder(lookup.order);
}

export async function createOrder(body) {
  const orderTypeError = validateOrderType(body?.orderType);
  if (orderTypeError) throw new HttpError(400, orderTypeError);
  const itemsResult = validateOrderItems(body?.items);
  if (typeof itemsResult === "string") throw new HttpError(400, itemsResult);

  const clientRef = String(body?.clientRef || "").trim();
  if (!validClientRef(clientRef)) throw new HttpError(400, "Invalid client reference.");
  const tableNumber = String(body?.tableNumber || "").trim().toUpperCase();
  if (tableNumber && (body.orderType !== "dine-in" || !/^T[0-9]{2}$/.test(tableNumber))) {
    throw new HttpError(400, "Table number must use the format T07 and is only valid for Dine-in orders.");
  }
  const { wanted } = itemsResult;
  const { menu } = await readMenu();
  const menuById = new Map(menu.map((item) => [item.id, item]));
  let preflightError = null;
  for (const [itemId, quantity] of wanted) {
    const item = menuById.get(itemId);
    if (!item || quantity > 99) {
      preflightError = new HttpError(400, "Invalid item in order.");
      break;
    }
    if (!item.inStock || (item.qtyAvailable !== null && item.qtyAvailable < quantity)) {
      preflightError = new HttpError(409, `Insufficient stock for ${item.name}.`, { itemId });
      break;
    }
  }

  if (preflightError) {
    return withLock(`client:${clientRef}`, async () => {
      const replay = await resolveClientReferenceReplay(
        clientRef,
        wanted,
        body.orderType,
        tableNumber
      );
      if (replay) return replay;
      throw preflightError;
    });
  }

  return withLock(`client:${clientRef}`, async () => {
    try {
      const order = await callDomain("create_order", {
        order_type: body.orderType === "dine-in" ? "Dine-in" : "Take-out",
        table_number: tableNumber || null,
        client_reference: clientRef,
        items: [...wanted].map(([item_code, qty]) => ({ item_code, qty }))
      });
      return toPublicOrder(order);
    } catch (error) {
      if (error.status !== 409) throw error;
      const replay = await resolveClientReferenceReplay(
        clientRef,
        wanted,
        body.orderType,
        tableNumber
      );
      if (replay) return replay;
      throw error;
    }
  });
}

export function toPublicOrder(order) {
  const publicOrderRef = String(order?.public_order_ref || "").trim();
  if (!publicOrderRef) {
    throw new Error("ERPNext did not return a public order reference.");
  }
  const displayOrderNumber = String(order?.id || "").match(/-(\d+)$/)?.[1];
  const total = order?.total == null ? null : Number(order.total);
  const currency = typeof order?.currency === "string" ? order.currency.trim() : "";
  return {
    orderId: publicOrderRef,
    publicOrderNumber: publicOrderRef,
    ...(displayOrderNumber ? { displayOrderNumber } : {}),
    ...(typeof order?.table_number === "string" && order.table_number.trim()
      ? { tableNumber: order.table_number.trim() }
      : {}),
    ...(Number.isFinite(total) && total >= 0 ? { total } : {}),
    ...(currency ? { currency } : {}),
    paymentStatus: order.payment_status,
    fulfillmentStatus: order.status
  };
}

export async function syncOfflineOperation(body, user = null) {
  const allowedFields = ["operationId", "deviceId", "operation", "payload"];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !allowedFields.includes(key)) ||
    allowedFields.some((key) => !(key in body))
  ) {
    throw new HttpError(400, "Only operationId, deviceId, operation, and payload are accepted.");
  }

  const operationId = String(body.operationId || "").trim();
  const deviceId = String(body.deviceId || "").trim();
  const operation = String(body.operation || "").trim();
  const payload = body.payload;
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(operationId)) {
    throw new HttpError(400, "A valid offline operation ID is required.");
  }
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(deviceId)) {
    throw new HttpError(400, "A valid offline device ID is required.");
  }
  if (!["create", "edit", "void"].includes(operation)) {
    throw new HttpError(400, "Only pre-payment create, edit, and void operations can be synchronized.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new HttpError(400, "The offline operation payload must be an object.");
  }

  const domainPayload = {};
  if (operation === "create") {
    if (!hasOnlyKeys(payload, ["orderType", "items", "clientRef"])) {
      throw new HttpError(400, "Offline order creation accepts only orderType, items, and clientRef.");
    }
    const orderTypeError = validateOrderType(payload.orderType);
    if (orderTypeError) throw new HttpError(400, orderTypeError);
    const itemsResult = validateOrderItems(payload.items);
    if (typeof itemsResult === "string") throw new HttpError(400, itemsResult);
    if (!validClientRef(payload.clientRef)) throw new HttpError(400, "Invalid client reference.");
    domainPayload.order_type = payload.orderType === "dine-in" ? "Dine-in" : "Take-out";
    domainPayload.client_reference = String(payload.clientRef).trim();
    domainPayload.items = [...itemsResult.wanted].map(([item_code, qty]) => ({ item_code, qty }));
  } else {
    if (!user?.username || user.role !== "cashier") {
      throw new HttpError(user ? 403 : 401, user ? "You don't have access to this." : "Please sign in again.");
    }
    throw new HttpError(
      403,
      "Offline order edits and voids are disabled pending effective-permission verification and separate approval.",
      {},
      "OFFLINE_EDIT_VOID_BLOCKED"
    );
  }

  const result = await callDomain("sync_offline_operation", {
    operation_id: operationId,
    device_id: deviceId,
    operation_type: operation,
    payload: domainPayload
  });
  const committed = result.status === "Committed";
  return {
    operationId: result.operation_id,
    deviceId: result.device_id,
    operation: result.operation_type,
    status: committed ? "COMMITTED" : "OUTCOME_UNKNOWN",
    replayed: Boolean(result.replayed),
    retryWithSameOperation: !committed,
    order: result.order ? toPublicOrder(result.order) : null
  };
}

function hasOnlyKeys(value, allowed) {
  return Object.keys(value).length === allowed.length &&
    allowed.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function sameOrderRequest(order, wanted, orderType, tableNumber) {
  const expectedType = orderType === "dine-in" ? "Dine-in" : "Take-out";
  if (order.order_type !== expectedType) return false;
  if (String(order.table_number || "") !== String(tableNumber || "")) return false;
  const existing = new Map(
    (order.items || []).map((item) => [String(item.item_code), Number(item.quantity)])
  );
  if (existing.size !== wanted.size) return false;
  return [...wanted].every(([itemCode, quantity]) => existing.get(itemCode) === quantity);
}

export async function payOrder(body, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  const orderId = String(body?.order_id || "");
  const paymentType = String(body?.payment_type || "");
  const paymentTypeError = validatePaymentType(paymentType);
  if (paymentTypeError) throw new HttpError(400, paymentTypeError);
  if (paymentType !== "Cash") {
    throw new HttpError(
      409,
      "Card and E-Wallet payments must use an order-scoped payment attempt.",
      {},
      "PAYMENT_METHOD_REQUIRES_ATTEMPT"
    );
  }
  const discount = discountRequest(body);
  const idempotencyKey = String(body?.idempotency_key || "").trim();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    throw new HttpError(400, "A valid payment idempotency key is required.");
  }

  return withLock(orderId, async () => {
    const result = await callDomain("record_payment", {
      sales_order: orderId,
      payment_method: paymentType,
      idempotency_key: idempotencyKey,
      actor_user: user.username || user.sub,
      cash_tendered: body.cash_tendered,
      reference_no: body.reference_no,
      cash_received_confirmed: body.cash_received_confirmed === true,
      discount_type: discount.type,
      discount_id_number: discount.idNumber,
      discount_id_verified: discount.verified
    }, "POST", frappeSessionCookie);
    if (result.status === "Expired") {
      throw new HttpError(409, "This unpaid order has expired.");
    }
    return {
      order_id: result.sales_order,
      payment_status: result.payment_status === "Confirmed"
        ? "ADVANCE_CONFIRMED"
        : result.payment_status === "Simulated"
          ? "SIMULATED"
          : result.payment_status,
      payment_type: result.payment_method,
      payment_entry: result.payment_entry,
      payment_attempt: result.payment_attempt,
      amount: result.amount,
      gross_total: result.gross_total ?? result.amount,
      vat_exempt_sales: result.vat_exempt_sales ?? 0,
      discount_amount: result.discount_amount ?? 0,
      discount_type: result.discount_type || "NONE",
      net_amount_payable: result.net_amount_payable ?? result.amount,
      cash_tendered: result.cash_tendered,
      change_due: result.change_due,
      currency: result.currency,
      simulated: result.simulated,
      financial_settlement: result.financial_settlement
    };
  });
}

export async function startPaymentAttempt(orderId, body, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  const paymentMethod = String(body?.method || "");
  const idempotencyKey = String(body?.idempotencyKey || "").trim();
  if (!["Card", "E-Wallet"].includes(paymentMethod)) {
    throw new HttpError(400, "Only Card and E-Wallet demo attempts are supported.");
  }
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    throw new HttpError(400, "A valid payment idempotency key is required.");
  }
  if (!demoMode) {
    throw new HttpError(409, "Simulated payment attempts are disabled outside the configured demonstration environment.");
  }
  const discount = discountRequest(body);

  return withLock(orderId, async () => {
    const attempt = await callDomain("start_payment_attempt", {
      sales_order: String(orderId),
      payment_method: paymentMethod,
      idempotency_key: idempotencyKey,
      actor_user: user.username || user.sub,
      discount_type: discount.type,
      discount_id_number: discount.idNumber,
      discount_id_verified: discount.verified
    }, "POST", frappeSessionCookie);
    return {
      ...cashierPaymentAttemptSummary(attempt),
      replayed: Boolean(attempt.replayed)
    };
  });
}

export async function getPaymentAttempt(orderId, attemptId, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  const attempt = await callDomain("get_payment_attempt", {
    sales_order: String(orderId),
    payment_attempt: String(attemptId),
    actor_user: user.username || user.sub
  }, "GET", frappeSessionCookie);
  return cashierPaymentAttemptSummary(attempt, true);
}

export async function getPaymentAttemptQr(orderId, attemptId, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  const source = await callDomain("get_demo_payment_qr_payload", {
    sales_order: String(orderId),
    payment_attempt: String(attemptId),
    actor_user: user.username || user.sub
  }, "POST", frappeSessionCookie);
  let payload;
  try {
    payload = JSON.parse(String(source.qr_payload || ""));
  } catch {
    throw new Error("ERPNext returned an invalid payment QR payload.");
  }
  if (
    !payload ||
    Array.isArray(payload) ||
    Object.keys(payload).length !== 2 ||
    payload.attemptId !== String(attemptId) ||
    !/^[a-f0-9]{64}$/.test(String(payload.capability || "")) ||
    typeof source.expires_at_utc !== "string" ||
    !Number.isFinite(Date.parse(source.expires_at_utc))
  ) {
    throw new Error("ERPNext returned an invalid payment QR payload.");
  }
  return {
    qrPayload: JSON.stringify(payload),
    expiresAt: source.expires_at_utc
  };
}

export async function cancelPaymentAttempt(orderId, attemptId, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  return withLock(orderId, async () => {
    const attempt = await callDomain("cancel_payment_attempt", {
      sales_order: String(orderId),
      payment_attempt: String(attemptId),
      actor_user: user.username || user.sub
    }, "POST", frappeSessionCookie)
    return cashierPaymentAttemptSummary(attempt, true);
  });
}

export async function simulateCardPaymentAttempt(orderId, attemptId, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  return withLock(orderId, async () => {
    const attempt = await callDomain("simulate_card_payment_attempt", {
      sales_order: String(orderId),
      payment_attempt: String(attemptId),
      actor_user: user.username || user.sub
    }, "POST", frappeSessionCookie)
    return cashierPaymentAttemptSummary(attempt, true);
  });
}

export async function submitEWalletDemoResult(attemptId, capability) {
  if (!/^[a-f0-9]{64}$/.test(String(capability || ""))) {
    throw new HttpError(
      401,
      "Capability is missing or invalid",
      {},
      "INVALID_CAPABILITY"
    );
  }
  const attempt = await callDomain("submit_demo_payment_result", {
    payment_attempt: String(attemptId),
    demo_capability: capability
  });
  const summary = cashierPaymentAttemptSummary(attempt, true);
  return {
    attemptId: summary.attemptId,
    state: summary.state,
    is_simulated: summary.is_simulated,
    resolvedAt: summary.resolvedAt
  };
}

export async function getEWalletDemoStatus(attemptId, capability) {
  if (!/^[a-f0-9]{64}$/.test(String(capability || ""))) {
    throw new HttpError(401, "Capability is missing or invalid", {}, "INVALID_CAPABILITY");
  }
  const result = await callDomain("get_demo_payment_attempt_status", {
    payment_attempt: String(attemptId),
    demo_capability: capability
  }, "POST");
  const allowedStates = new Set([
    "PENDING",
    "SUCCEEDED",
    "FAILED",
    "EXPIRED",
    "CANCELLED",
    "ORDER_PAYMENT_RECORDED",
    "ORDER_CLOSED"
  ]);
  if (!result || !allowedStates.has(result.state)) {
    throw new Error("ERPNext returned an invalid E-Wallet payment status.");
  }
  return { attemptId: String(attemptId), state: result.state };
}

export async function getCommittedReceipt(id, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  const source = await callDomain(
    "get_receipt",
    {
      sales_order: String(id),
      actor_user: user.username || user.sub
    },
    "GET",
    frappeSessionCookie
  );
  if (
    !source ||
    !source.sales_order ||
    !source.public_order_number ||
    !source.sales_invoice ||
    typeof source.issued_at_utc !== "string" ||
    !Number.isFinite(Date.parse(source.issued_at_utc)) ||
    typeof source.currency !== "string" ||
    !/^[A-Z]{3}$/.test(source.currency) ||
    !Array.isArray(source.items) ||
    !Array.isArray(source.tenders) ||
    typeof source.simulated !== "boolean"
  ) {
    throw new Error("ERPNext returned an invalid receipt.");
  }
  const amount = (value) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error("ERPNext returned an invalid receipt amount.");
    return parsed;
  };
  const items = source.items.map((item) => {
    if (!item.item_code || !item.item_name) {
      throw new Error("ERPNext returned an invalid receipt item.");
    }
    return {
      itemCode: item.item_code,
      itemName: item.item_name,
      quantity: amount(item.quantity),
      unitPrice: amount(item.unit_price),
      lineTotal: amount(item.amount)
    };
  });
  const tenders = source.tenders.map((tender) => {
    if (!tender.method) throw new Error("ERPNext returned an invalid receipt tender.");
    return {
      method: tender.method,
      amount: amount(tender.amount),
      cashTendered: amount(tender.cash_tendered ?? 0)
    };
  });
  if (tenders.length !== 1) {
    throw new Error("ERPNext returned an invalid receipt tender count.");
  }
  const sourceTender = source.tenders[0];
  const receipt = {
    orderId: source.sales_order,
    publicOrderNumber: source.public_order_number,
    invoiceNumber: source.sales_invoice,
    issuedAt: source.issued_at_utc,
    currency: source.currency,
    grossTotal: amount(sourceTender.gross_total ?? source.net_total),
    vatAmount: amount(source.tax_total),
    vatExemptAmount: amount(sourceTender.vat_exempt_sales ?? 0),
    discountAmount: amount(sourceTender.discount_amount ?? 0),
    discountType: String(sourceTender.discount_type || "NONE"),
    discountIdNumber: String(sourceTender.discount_id_number || ""),
    discountIdVerified: sourceTender.discount_id_verified === true,
    netAmountPayable: amount(sourceTender.net_amount_payable ?? source.total),
    items,
    totals: {
      subtotal: amount(source.net_total),
      tax: amount(source.tax_total),
      total: amount(source.total)
    },
    tenders,
    cashTendered: amount(sourceTender.cash_tendered ?? 0),
    is_simulated: source.simulated
  };
  const change = amount(source.change_due ?? sourceTender.change_due ?? 0);
  if (tenders[0].method === "Cash") {
    receipt.change = change;
  }
  if (source.simulated) {
    if (source.simulation_label !== "SIMULATED — NOT PROVIDER SETTLED") {
      throw new Error("ERPNext returned an invalid simulated receipt marker.");
    }
    receipt.simulationLabel = source.simulation_label;
  }
  return receipt;
}

export async function listOrders(user, query = {}) {
  const frappeSessionCookie = requireFrappeSession(user);
  const body = { actor_user: user.username || user.sub };
  for (const [sourceKey, targetKey] of [
    ["status", "status"],
    ["createdFrom", "created_from"],
    ["createdTo", "created_to"],
    ["publicOrderNumber", "public_order_number"],
    ["cursor", "cursor"],
    ["limit", "limit"]
  ]) {
    if (query[sourceKey] !== undefined) body[targetKey] = query[sourceKey];
  }
  return callDomain("list_orders", body, "GET", frappeSessionCookie);
}

export async function getPublicStatusSnapshot() {
  return callDomain("get_public_status_snapshot", {}, "GET");
}

export async function getKitchenQueue(user, { cursor, limit } = {}) {
  const frappeSessionCookie = requireFrappeSession(user);
  const body = { actor_user: user.username || user.sub };
  if (cursor !== undefined) body.cursor = cursor;
  if (limit !== undefined) body.limit = limit;
  return callDomain("get_kitchen_queue", body, "GET", frappeSessionCookie);
}

export async function getOrderChecklists(id, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  return callDomain("get_checklists", {
    sales_order: String(id),
    actor_user: user.username || user.sub
  }, "GET", frappeSessionCookie);
}

export async function getOrderStatusHistory(id, user, { cursor, limit } = {}) {
  const frappeSessionCookie = requireFrappeSession(user);
  const body = {
    sales_order: String(id),
    actor_user: user.username || user.sub
  };
  if (cursor !== undefined) body.cursor = cursor;
  if (limit !== undefined) body.limit = limit;
  return callDomain("get_order_status_history", body, "GET", frappeSessionCookie);
}

export async function updateChecklist(id, checklistId, isComplete, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  const completed = checklistValue(isComplete);
  return withLock(id, () =>
    callDomain("update_checklist", {
      sales_order: String(id),
      checklist_item: String(checklistId),
      is_complete: completed,
      actor_user: user.username || user.sub
    }, "POST", frappeSessionCookie)
  );
}

export async function updateOrder(id, patch, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  return withLock(id, async () => {
    const actorUser = user.username || user.sub;
    if (Array.isArray(patch.items)) {
      return callDomain("modify_order", {
        sales_order: String(id),
        items: patch.items.map((item) => ({
          item_code: String(item.id || item.item_code || ""),
          qty: Number(item.quantity ?? item.qty)
        })),
        actor_user: actorUser
      }, "POST", frappeSessionCookie);
    }
    const status = String(patch.fulfillmentStatus || "").toLowerCase();
    if (status === "accepted") {
      return callDomain("accept_order", { sales_order: String(id), actor_user: actorUser }, "POST", frappeSessionCookie);
    }
    if (status === "ready") {
      return callDomain("mark_ready", { sales_order: String(id), actor_user: actorUser }, "POST", frappeSessionCookie);
    }
    if (status === "completed") {
      return callDomain("complete_order", { sales_order: String(id), actor_user: actorUser }, "POST", frappeSessionCookie);
    }
    if (status === "preparing") {
      return callDomain("accept_order", { sales_order: String(id), actor_user: actorUser }, "POST", frappeSessionCookie);
    }
    throw new HttpError(422, "Unsupported order change.", {}, "ORDER_UPDATE_INVALID_REQUEST");
  });
}

async function transitionOrder(method, id, body, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  const reason = body?.reason;
  const idempotencyKey = body?.idempotencyKey;
  if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500) {
    throw new HttpError(422, "A reason from 1 to 500 characters is required.");
  }
  if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    throw new HttpError(422, "A valid idempotency key is required.");
  }
  const result = await withLock(id, () =>
    callDomain(method, {
      sales_order: String(id),
      reason: reason.trim(),
      idempotency_key: idempotencyKey,
      actor_user: user.username || user.sub
    }, "POST", frappeSessionCookie)
  );
  const expectedStatus = method === "void_order" ? "Voided" : "Rejected";
  if (
    !result ||
    result.order_id !== String(id) ||
    result.status !== expectedStatus ||
    typeof result.updated_at !== "string" ||
    !Number.isFinite(Date.parse(result.updated_at))
  ) {
    throw new Error("ERPNext returned an invalid order transition response.");
  }
  return {
    orderId: result.order_id,
    status: result.status,
    updatedAt: result.updated_at
  };
}

export async function voidOrder(id, body, user) {
  return transitionOrder("void_order", id, body, user);
}

export async function refundOrder(id, body, user) {
  const frappeSessionCookie = requireFrappeSession(user);
  const reason = body?.reason;
  const idempotencyKey = body?.idempotencyKey;
  if (typeof reason !== "string" || !reason.trim() || reason.trim().length > 500) {
    throw new HttpError(422, "A reason from 1 to 500 characters is required.");
  }
  if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    throw new HttpError(422, "A valid idempotency key is required.");
  }
  if (body?.confirmFullRefund !== true) {
    throw new HttpError(422, "Explicit confirmation of the full refund is required.");
  }

  return withLock(id, async () => {
    const result = await callDomain("refund_order", {
      sales_order: String(id),
      reason: reason.trim(),
      idempotency_key: idempotencyKey,
      confirm_full_refund: true,
      actor_user: user.username || user.sub
    }, "POST", frappeSessionCookie);
    if (
      result?.payment_status !== "REFUNDED" ||
      !result.refund?.credit_note ||
      !result.refund?.payment_entry ||
      !Number.isFinite(Number(result.refund.amount)) ||
      typeof result.refund.simulated !== "boolean"
    ) {
      throw new Error("ERPNext returned an invalid full-refund result.");
    }
    return result;
  });
}

export async function rejectOrder(id, body, user) {
  return transitionOrder("reject_order", id, body, user);
}

function requireFrappeSession(user) {
  if (!user?.frappeSessionCookie) {
    throw new HttpError(401, "Please sign in again.");
  }
  return user.frappeSessionCookie;
}

async function callDomain(method, body, httpMethod = "POST", frappeSessionCookie = null) {
  try {
    return await callCrispyHaven(method, body, httpMethod, frappeSessionCookie);
  } catch (error) {
    if (error.status === 417 && method === "get_kitchen_queue") {
      throw new HttpError(
        422,
        cleanFrappeMessage(error.message),
        {},
        "KITCHEN_QUEUE_INVALID_QUERY"
      );
    }
    if (
      method === "submit_demo_payment_result" &&
      [404, 417].includes(error.status)
    ) {
      throw new HttpError(
        409,
        "Attempt cannot accept this result",
        {},
        "ATTEMPT_CONFLICT"
      );
    }
    if (
      method === "submit_demo_payment_result" &&
      error.status === 403 &&
      /demo payment capability/i.test(String(error.message || ""))
    ) {
      throw new HttpError(
        401,
        "Capability is missing or invalid",
        {},
        "INVALID_CAPABILITY"
      );
    }
    if (
      method === "get_demo_payment_qr_payload" &&
      [404, 417].includes(error.status)
    ) {
      throw new HttpError(
        409,
        "Attempt cannot accept this result",
        {},
        "ATTEMPT_CONFLICT"
      );
    }
    if (
      method === "get_demo_payment_qr_payload" &&
      error.status === 403 &&
      /demo payment capability/i.test(String(error.message || ""))
    ) {
      throw new HttpError(
        409,
        "Attempt cannot accept this result",
        {},
        "ATTEMPT_CONFLICT"
      );
    }
    if (
      error.status === 417 &&
      (method === "list_orders" || method === "get_order_status_history")
    ) {
      throw new HttpError(417, cleanFrappeMessage(error.message));
    }
    if (error.status === 417) throw new HttpError(409, cleanFrappeMessage(error.message));
    if (error.status === 401) throw new HttpError(401, "Please sign in again.");
    if (error.status === 403 || error.status === 404 || error.status === 400) {
      throw new HttpError(error.status, cleanFrappeMessage(error.message));
    }
    throw error;
  }
}

function cashierPaymentAttemptSummary(attempt, includeResolvedAt = false) {
  if (
    ["Initiated", "Outcome Unknown", "Retry Exhausted"].includes(
      attempt.payment_status
    )
  ) {
    throw new HttpError(
      409,
      "The payment attempt requires reconciliation before it can continue.",
      {},
      "ATTEMPT_CONFLICT"
    );
  }
  const state = {
    Pending: "PENDING",
    Simulated: "SUCCEEDED",
    Confirmed: "SUCCEEDED",
    Failed: "FAILED",
    Cancelled: "CANCELED",
    Canceled: "CANCELED",
    Expired: "EXPIRED"
  }[attempt.payment_status];
  const amount = Number(attempt.amount);
  const grossTotal = Number(attempt.gross_total ?? attempt.amount);
  const vatExemptSales = Number(attempt.vat_exempt_sales ?? 0);
  const discountAmount = Number(attempt.discount_amount ?? 0);
  const netAmountPayable = Number(attempt.net_amount_payable ?? attempt.amount);
  const discountType = String(attempt.discount_type || "NONE");
  const discountIdVerified = attempt.discount_id_verified === true;
  if (
    !attempt.payment_attempt ||
    !attempt.payment_method ||
    !state ||
    !Number.isFinite(amount) ||
    !Number.isFinite(grossTotal) ||
    !Number.isFinite(vatExemptSales) ||
    !Number.isFinite(discountAmount) ||
    !Number.isFinite(netAmountPayable) ||
    Math.abs(netAmountPayable - amount) > 0.01 ||
    !["NONE", "SENIOR", "PWD"].includes(discountType) ||
    (discountType !== "NONE" && (!discountIdVerified || vatExemptSales <= 0 || discountAmount <= 0)) ||
    !attempt.currency ||
    typeof attempt.simulated !== "boolean"
  ) {
    throw new Error("ERPNext returned an invalid payment attempt.");
  }
  const summary = {
    attemptId: attempt.payment_attempt,
    method: attempt.payment_method,
    state,
    amount,
    grossTotal,
    vatExemptSales,
    discountAmount,
    discountType,
    discountIdVerified,
    netAmountPayable: Number(attempt.net_amount_payable ?? attempt.amount),
    currency: attempt.currency,
    expiresAt: attempt.expires_at_utc || null,
    is_simulated: attempt.simulated
  };
  if (includeResolvedAt) summary.resolvedAt = attempt.resolved_at_utc || null;
  return summary;
}

function discountRequest(body) {
  const type = String(body?.discountType ?? body?.discount_type ?? "NONE").trim().toUpperCase();
  const idNumber = String(body?.discountId ?? body?.discount_id_number ?? "").trim();
  if (!["NONE", "SENIOR", "PWD"].includes(type)) {
    throw new HttpError(400, "Unsupported discount type.");
  }
  if (type === "NONE" && idNumber) {
    throw new HttpError(400, "A discount ID cannot be supplied without a discount type.");
  }
  if (type !== "NONE" && !/^[A-Za-z0-9-]{6,}$/.test(idNumber)) {
    throw new HttpError(400, "A valid Senior Citizen or PWD ID is required.");
  }
  const verified = body?.discountIdVerified === true || body?.discount_id_verified === true;
  if (type !== "NONE" && !verified) {
    throw new HttpError(400, "Confirm that the original Senior Citizen or PWD ID was checked.");
  }
  return { type, idNumber, verified };
}

function cleanFrappeMessage(message) {
  return String(message || "ERPNext rejected the operation.")
    .replace(/^.*(?:ValidationError|PermissionError):\s*/s, "")
    .slice(0, 500);
}

function stripHtml(value = "") {
  return String(value).replace(/<[^>]*>/g, "").trim();
}

function checklistValue(value) {
  if (typeof value !== "boolean") {
    throw new HttpError(
      422,
      "Checklist completion must be a boolean.",
      {},
      "CHECKLIST_INVALID_COMPLETION"
    );
  }
  return value ? 1 : 0;
}

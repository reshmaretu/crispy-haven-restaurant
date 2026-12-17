import assert from "node:assert/strict";
import { test } from "node:test";
import {
  configureOrderLockRedis,
  getCommittedReceipt,
  getOrderStatusHistory,
  listOrders,
  refundOrder,
  updateOrder,
  voidOrder,
  rejectOrder
} from "./order-service.js";
import {
  getOrderChecklistsHandler,
  getKitchenQueueHandler,
  getOrderStatusHistoryHandler,
  listOrdersHandler,
  refundOrderHandler,
  receiptHandler,
  updateChecklistHandler,
  voidOrderHandler,
  rejectOrderHandler
} from "./routes/orders.js";

test("order mutations derive actor from the authenticated user and require their Frappe session", async () => {
  configureOrderLockRedis({
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    }
  });

  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({ message: { status: "Accepted" } })
    };
  };

  try {
    await updateOrder(
      "SO-TEST",
      { fulfillmentStatus: "accepted", actor_user: "Administrator" },
      {
        username: "staff@example.com",
        role: "kitchen_staff",
        frappeSessionCookie: "sid=authenticated-user-session"
      }
    );
    assert.match(request.url, /accept_order$/);
    assert.equal(request.options.headers.Cookie, "sid=authenticated-user-session");
    assert.equal(request.options.headers.Authorization, undefined);
    assert.equal(JSON.parse(request.options.body).actor_user, "staff@example.com");
  } finally {
    globalThis.fetch = originalFetch;
  }

  await assert.rejects(
    updateOrder("SO-TEST", { fulfillmentStatus: "accepted" }, { username: "staff@example.com" }),
    (error) => error.status === 401
  );
  await assert.rejects(
    updateOrder(
      "SO-TEST",
      { fulfillmentStatus: "voided", reason: "Customer request", idempotencyKey: "void-001-key" },
      {
        username: "cashier@example.com",
        role: "cashier",
        frappeSessionCookie: "sid=cashier-session"
      }
    ),
    (error) => error.status === 422
  );
});

test("Kitchen start-preparing uses its role-authorized idempotent accept operation", async () => {
  configureOrderLockRedis({
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    }
  });

  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ message: { status: "Preparing" } })
    };
  };

  try {
    const user = {
      username: "kitchen@example.com",
      role: "kitchen_staff",
      frappeSessionCookie: "sid=kitchen-session"
    };
    const result = await updateOrder(
      "SAL-ORD-2026-00002",
      { fulfillmentStatus: "preparing" },
      user
    );

    assert.deepEqual(result, { status: "Preparing" });
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /accept_order$/);
    assert.equal(requests[0].options.headers.Cookie, "sid=kitchen-session");
    assert.equal(JSON.parse(requests[0].options.body).actor_user, user.username);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("cashier order list and receipt use the authenticated Frappe session", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const message = url.includes("get_receipt")
      ? {
          sales_order: "SO-TEST",
          public_order_number: "opaque-order-number",
          sales_invoice: "ACC-SINV-TEST",
          issued_at_utc: "2026-12-06T02:00:00Z",
          items: [{
            item_code: "ITEM-1",
            item_name: "Test item",
            quantity: 1,
            unit_price: 125,
            amount: 125
          }],
          currency: "PHP",
          net_total: 125,
          tax_total: 0,
          total: 125,
          payment_method: "Cash",
          tenders: [{
            method: "Cash",
            amount: 125,
            gross_total: 150,
            vat_exempt_sales: 125,
            discount_amount: 25,
            discount_type: "SENIOR",
            discount_id_number: "SC-123",
            discount_id_verified: true,
            net_amount_payable: 125,
            cash_tendered: 150,
            change_due: 25
          }],
          change_due: 25,
          simulated: false
        }
      : { orders: [], next_cursor: null };
    return {
      ok: true,
      status: 200,
      json: async () => ({ message })
    };
  };

  const response = () => ({
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  });
  const user = {
    username: "cashier@example.test",
    role: "cashier",
    frappeSessionCookie: "sid=cashier-session"
  };

  try {
    const listResponse = response();
    await listOrdersHandler({ user, query: {} }, listResponse);
    assert.deepEqual(listResponse.body, { orders: [], nextCursor: null });

    const receiptResponse = response();
    await receiptHandler({ params: { id: "SO-TEST" }, user }, receiptResponse);
    assert.deepEqual(receiptResponse.body, {
      orderId: "SO-TEST",
      publicOrderNumber: "opaque-order-number",
      invoiceNumber: "ACC-SINV-TEST",
      issuedAt: "2026-12-06T02:00:00Z",
      currency: "PHP",
      grossTotal: 150,
      vatAmount: 0,
      vatExemptAmount: 125,
      discountAmount: 25,
      discountType: "SENIOR",
      discountIdNumber: "SC-123",
      discountIdVerified: true,
      netAmountPayable: 125,
      items: [{
        itemCode: "ITEM-1",
        itemName: "Test item",
        quantity: 1,
        unitPrice: 125,
        lineTotal: 125
      }],
      totals: { subtotal: 125, tax: 0, total: 125 },
      tenders: [{ method: "Cash", amount: 125, cashTendered: 150 }],
      cashTendered: 150,
      is_simulated: false,
      change: 25
    });
    assert.equal("discount_id_number" in receiptResponse.body, false);
    assert.equal("receipt" in receiptResponse.body, false);

    for (const request of requests) {
      assert.equal(request.options.headers.Cookie, "sid=cashier-session");
      assert.equal(request.options.headers.Authorization, undefined);
    }
    const listRequest = requests.find((request) =>
      String(request.url).includes("list_orders")
    );
    assert.equal(new URL(listRequest.url).searchParams.get("actor_user"), user.username);
  } finally {
    globalThis.fetch = originalFetch;
  }

  await assert.rejects(listOrders(), (error) => error.status === 401);
  await assert.rejects(getOrderStatusHistory("SO-TEST"), (error) => error.status === 401);
  await assert.rejects(getCommittedReceipt("SO-TEST"), (error) => error.status === 401);
});

test("Cashier order query sends approved filters and returns only the selected projection", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          orders: [{
            order_id: "SO-INTERNAL",
            display_order_number: "00009",
            public_order_number: "opaque-order-number",
            status: "Preparing",
            order_type: "Take-out",
            created_at: "2026-12-06T02:00:00Z",
            total: 125,
            currency: "PHP",
            payment_state: "SIMULATED",
            items: [{
              item_code: "ITEM-1",
              item_name: "Test item",
              quantity: 1,
              rate: 125
            }],
            customer: "must-not-be-returned",
            payment_entry: "must-not-be-returned"
          }],
          next_cursor: "cursor-next"
        }
      })
    };
  };

  try {
    const user = {
      username: "cashier@example.test",
      role: "cashier",
      frappeSessionCookie: "sid=cashier-session"
    };
    const response = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      }
    };
    await listOrdersHandler(
      {
        user,
        query: {
          status: "Preparing",
          createdFrom: "2026-12-01T00:00:00Z",
          publicOrderNumber: "opaque-order-number",
          limit: "20"
        }
      },
      response
    );

    assert.deepEqual(response.body, {
      orders: [{
        orderId: "SO-INTERNAL",
        publicOrderNumber: "opaque-order-number",
        displayOrderNumber: "00009",
        status: "Preparing",
        orderType: "Take-out",
        createdAt: "2026-12-06T02:00:00Z",
        total: 125,
        currency: "PHP",
        paymentState: "SIMULATED",
        items: [{
          itemCode: "ITEM-1",
          itemName: "Test item",
          quantity: 1,
          unitPrice: 125
        }]
      }],
      nextCursor: "cursor-next"
    });
    const params = new URL(request.url).searchParams;
    assert.equal(params.get("actor_user"), user.username);
    assert.equal(params.get("status"), "Preparing");
    assert.equal(params.get("created_from"), "2026-12-01T00:00:00Z");
    assert.equal(params.get("public_order_number"), "opaque-order-number");
    assert.equal(params.get("limit"), "20");
    assert.equal(request.options.headers.Cookie, "sid=cashier-session");
    assert.equal(request.options.headers.Authorization, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("void and reject mutations pass reason, idempotency key, and authenticated actor", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  const responses = [
    { order_id: "SO-TEST", status: "Voided", updated_at: "2026-12-06T02:00:00Z" },
    { order_id: "SO-TEST", status: "Rejected", updated_at: "2026-12-06T02:01:00Z" }
  ];
  configureOrderLockRedis({
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    }
  });
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      json: async () => ({ message: responses.shift() })
    };
  };

  try {
    const cashier = {
      username: "cashier@example.test",
      frappeSessionCookie: "sid=cashier-session"
    };
    const kitchen = {
      username: "kitchen@example.test",
      frappeSessionCookie: "sid=kitchen-session"
    };
    const voidResult = await voidOrder(
      "SO-TEST",
      { reason: "Customer requested cancellation", idempotencyKey: "void-001-key" },
      cashier
    );
    const rejectResult = await rejectOrder(
      "SO-TEST",
      { reason: "Unavailable item", idempotencyKey: "reject-001-key" },
      kitchen
    );
    assert.deepEqual(voidResult, {
      orderId: "SO-TEST",
      status: "Voided",
      updatedAt: "2026-12-06T02:00:00Z"
    });
    assert.deepEqual(rejectResult, {
      orderId: "SO-TEST",
      status: "Rejected",
      updatedAt: "2026-12-06T02:01:00Z"
    });

    assert.match(requests[0].url, /void_order$/);
    assert.match(requests[1].url, /reject_order$/);
    assert.deepEqual(JSON.parse(requests[0].options.body), {
      sales_order: "SO-TEST",
      reason: "Customer requested cancellation",
      idempotency_key: "void-001-key",
      actor_user: cashier.username
    });
    assert.deepEqual(JSON.parse(requests[1].options.body), {
      sales_order: "SO-TEST",
      reason: "Unavailable item",
      idempotency_key: "reject-001-key",
      actor_user: kitchen.username
    });
    assert.equal(requests[0].options.headers.Cookie, cashier.frappeSessionCookie);
    assert.equal(requests[1].options.headers.Cookie, kitchen.frappeSessionCookie);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("full refund mutation is Cashier-session-bound and sends explicit confirmation", async () => {
  configureOrderLockRedis({
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    }
  });
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          payment_status: "REFUNDED",
          refund: {
            credit_note: "SINV-RET-1",
            payment_entry: "ACC-PAY-RET-1",
            amount: 250,
            simulated: false
          }
        }
      })
    };
  };
  const cashier = {
    username: "cashier@example.test",
    role: "cashier",
    frappeSessionCookie: "sid=cashier-session"
  };
  try {
    await refundOrder(
      "SO-TEST",
      { reason: "Customer request", idempotencyKey: "refund-001-key", confirmFullRefund: true },
      cashier
    );
    assert.match(request.url, /refund_order$/);
    assert.equal(request.options.headers.Cookie, cashier.frappeSessionCookie);
    assert.deepEqual(JSON.parse(request.options.body), {
      sales_order: "SO-TEST",
      reason: "Customer request",
      idempotency_key: "refund-001-key",
      confirm_full_refund: true,
      actor_user: cashier.username
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("refund route requires exact body fields and explicit full-refund confirmation", async () => {
  const response = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
  await refundOrderHandler({
    params: { id: "SO-TEST" },
    body: { reason: "Customer request", idempotencyKey: "refund-001-key" },
    user: { username: "cashier@example.test" }
  }, response);
  assert.equal(response.statusCode, 422);
  assert.equal(response.body.error.code, "INVALID_REQUEST");
});

test("void and reject routes reject incomplete transition requests", async () => {
  const response = () => ({
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  });
  const user = { username: "staff@example.test" };
  const invalidRequest = {
    params: { id: "SO-TEST" },
    body: { reason: "", idempotencyKey: "short" },
    user
  };
  const voidResponse = response();
  await voidOrderHandler(invalidRequest, voidResponse);
  const rejectResponse = response();
  await rejectOrderHandler(invalidRequest, rejectResponse);

  assert.equal(voidResponse.statusCode, 422);
  assert.equal(voidResponse.body.error.code, "INVALID_REQUEST");
  assert.equal(rejectResponse.statusCode, 422);
  assert.equal(rejectResponse.body.error.code, "INVALID_REQUEST");
});

test("void and reject routes return the frozen flat transition shape", async () => {
  const originalFetch = globalThis.fetch;
  const responses = [
    { order_id: "SO-VOID", status: "Voided", updated_at: "2026-12-06T02:00:00Z" },
    { order_id: "SO-REJECT", status: "Rejected", updated_at: "2026-12-06T02:01:00Z" }
  ];
  configureOrderLockRedis({
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    }
  });
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: responses.shift() })
  });
  const response = () => ({
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  });
  const user = {
    username: "staff@example.test",
    frappeSessionCookie: "sid=staff-session"
  };
  const body = { reason: "Unavailable", idempotencyKey: "transition-001" };

  try {
    const voidResponse = response();
    await voidOrderHandler({ params: { id: "SO-VOID" }, body, user }, voidResponse);
    assert.deepEqual(voidResponse.body, {
      orderId: "SO-VOID",
      status: "Voided",
      updatedAt: "2026-12-06T02:00:00Z"
    });

    const rejectResponse = response();
    await rejectOrderHandler({ params: { id: "SO-REJECT" }, body, user }, rejectResponse);
    assert.deepEqual(rejectResponse.body, {
      orderId: "SO-REJECT",
      status: "Rejected",
      updatedAt: "2026-12-06T02:01:00Z"
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cashier order query rejects unsupported filters before contacting ERPNext", async () => {
  const originalFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = async () => {
    fetched = true;
    throw new Error("unexpected upstream request");
  };
  try {
    const response = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      }
    };
    await listOrdersHandler(
      {
        user: { username: "cashier@example.test" },
        query: { customerEmail: "not-supported@example.test" }
      },
      response
    );
    assert.equal(response.statusCode, 422);
    assert.equal(response.body.error.code, "INVALID_REQUEST");
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cashier status history is order-scoped, cursor-paginated, and minimally projected", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          events: [{
            event_id: "COMMENT-PRIVATE",
            status: "Preparing",
            occurred_at_utc: "2026-12-06T02:00:00Z",
            actor_user: "must-not-be-returned",
            reason: "must-not-be-returned"
          }],
          next_cursor: "history-next"
        }
      })
    };
  };

  try {
    const user = {
      username: "cashier@example.test",
      role: "cashier",
      frappeSessionCookie: "sid=cashier-session"
    };
    const response = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      }
    };
    await getOrderStatusHistoryHandler(
      {
        params: { id: "SO-PRIVATE" },
        query: { cursor: "history-current", limit: "10" },
        user
      },
      response
    );

    assert.deepEqual(response.body, {
      events: [{
        eventId: "COMMENT-PRIVATE",
        status: "Preparing",
        occurredAt: "2026-12-06T02:00:00Z"
      }],
      nextCursor: "history-next"
    });
    assert.match(new URL(request.url).pathname, /get_order_status_history$/);
    const params = new URL(request.url).searchParams;
    assert.equal(params.get("sales_order"), "SO-PRIVATE");
    assert.equal(params.get("actor_user"), user.username);
    assert.equal(params.get("cursor"), "history-current");
    assert.equal(params.get("limit"), "10");
    assert.equal(request.options.headers.Cookie, "sid=cashier-session");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cashier status history rejects invalid pagination before contacting ERPNext", async () => {
  const originalFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = async () => {
    fetched = true;
    throw new Error("unexpected upstream request");
  };
  try {
    const response = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      }
    };
    await getOrderStatusHistoryHandler(
      {
        params: { id: "SO-PRIVATE" },
        query: { limit: "51" },
        user: { username: "cashier@example.test" }
      },
      response
    );
    assert.equal(response.statusCode, 422);
    assert.equal(response.body.error.code, "INVALID_REQUEST");
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Frappe cursor validation maps to INVALID_REQUEST for order query and history", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const method = new URL(url).pathname.split("/").pop();
    return {
      ok: false,
      status: 417,
      statusText: "Expectation Failed",
      json: async () => ({
        exception: `frappe.exceptions.ValidationError: ${method} cursor is invalid.`
      })
    };
  };

  const response = () => ({
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  });

  try {
    const user = {
      username: "cashier@example.test",
      role: "cashier",
      frappeSessionCookie: "sid=cashier-session"
    };
    const orderQueryResponse = response();
    await listOrdersHandler({
      query: { cursor: "opaque-order-query-cursor" },
      user
    }, orderQueryResponse);
    assert.equal(orderQueryResponse.statusCode, 422);
    assert.deepEqual(orderQueryResponse.body.error, {
      code: "INVALID_REQUEST",
      message: "Order query is invalid."
    });

    const historyResponse = response();
    await getOrderStatusHistoryHandler({
      params: { id: "SO-PRIVATE" },
      query: { cursor: "opaque-history-cursor" },
      user
    }, historyResponse);
    assert.equal(historyResponse.statusCode, 422);
    assert.deepEqual(historyResponse.body.error, {
      code: "INVALID_REQUEST",
      message: "Order status history query is invalid."
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Kitchen queue is actor-bound and returns only the approved workflow projection", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          orders: [{
            order_id: "SO-PRIVATE",
            public_order_number: "opaque-order-number",
            display_order_number: "00009",
            status: "Preparing",
            order_type: "Take-out",
            created_at: "2026-12-06T02:00:00Z",
            items: [{
              item_code: "ITEM-1",
              item_name: "Test item",
              quantity: 2,
              checklists: [{
                id: "KCI-1",
                sales_order_item: "SOI-1",
                task_label: "Prepare",
                is_required: true,
                is_complete: false,
                position: 1
              }]
            }]
          }],
          next_cursor: "next-page"
        }
      })
    };
  };

  const response = {
    body: null,
    json(body) {
      this.body = body;
      return this;
    },
    status() {
      return this;
    }
  };

  try {
    await getKitchenQueueHandler(
      {
        user: {
          username: "kitchen@example.test",
          role: "kitchen_staff",
          frappeSessionCookie: "sid=kitchen-session"
        },
        query: { cursor: "current-page", limit: "20" }
      },
      response
    );

    assert.match(request.url, /get_kitchen_queue\?/);
    const url = new URL(request.url);
    assert.equal(url.searchParams.get("actor_user"), "kitchen@example.test");
    assert.equal(url.searchParams.get("cursor"), "current-page");
    assert.equal(url.searchParams.get("limit"), "20");
    assert.equal(request.options.headers.Cookie, "sid=kitchen-session");
    assert.deepEqual(response.body, {
      orders: [{
        orderId: "SO-PRIVATE",
        publicOrderNumber: "opaque-order-number",
        displayOrderNumber: "00009",
        status: "Preparing",
        orderType: "Take-out",
        createdAt: "2026-12-06T02:00:00Z",
        items: [{
          itemCode: "ITEM-1",
          itemName: "Test item",
          quantity: 2,
          checklists: [{
            id: "KCI-1",
            taskLabel: "Prepare",
            isRequired: true,
            isComplete: false,
            position: 1
          }]
        }]
      }],
      nextCursor: "next-page"
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Kitchen queue rejects a missing display order number from the backend", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      message: { orders: [{ order_id: "SO-PRIVATE", display_order_number: "opaque-ref" }] }
    })
  });
  const response = {
    statusCode: 200,
    body: null,
    json(body) {
      this.body = body;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    }
  };

  try {
    await getKitchenQueueHandler({
      user: {
        username: "kitchen@example.test",
        role: "kitchen_staff",
        frappeSessionCookie: "sid=kitchen-session"
      },
      query: {}
    }, response);
    assert.equal(response.statusCode, 502);
    assert.equal(response.body.error.code, "KITCHEN_QUEUE_UNAVAILABLE");
    assert.equal(response.body.orders, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Kitchen queue and checklist reject invalid query/body fields with stable errors", async () => {
  const queueResponse = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
  await getKitchenQueueHandler({ query: { limit: "51" } }, queueResponse);
  assert.equal(queueResponse.statusCode, 422);
  assert.deepEqual(queueResponse.body.error, {
    code: "INVALID_REQUEST",
    message: "Kitchen queue accepts only a valid cursor and a limit from 1 to 50."
  });

  const checklistResponse = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
  await updateChecklistHandler(
    {
      params: { id: "SO-TEST", checklistId: "KCI-TEST" },
      body: { isComplete: true, actor_user: "forbidden" }
    },
    checklistResponse
  );
  assert.equal(checklistResponse.statusCode, 422);
  assert.deepEqual(checklistResponse.body.error, {
    code: "INVALID_REQUEST",
    message: "Only a boolean isComplete value is accepted."
  });
});

test("checklist reads expose order/item linkage, item identity, state, and stable position", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: [{
          id: "KCI-1",
          sales_order: "SO-1",
          sales_order_item: "SOI-1",
          item_code: "ITEM-1",
          item_name: "Test item",
          task_label: "Prepare",
          is_required: true,
          is_complete: false,
          position: 2,
          completed_by: "internal-user"
        }]
      })
    };
  };
  const response = {
    body: null,
    json(body) {
      this.body = body;
      return this;
    },
    status() {
      return this;
    }
  };

  try {
    await getOrderChecklistsHandler(
      {
        params: { id: "SO-1" },
        user: {
          username: "kitchen@example.test",
          role: "kitchen_staff",
          frappeSessionCookie: "sid=kitchen-session"
        }
      },
      response
    );
    assert.match(request.url, /get_checklists\?/);
    assert.equal(request.options.headers.Cookie, "sid=kitchen-session");
    assert.deepEqual(response.body, {
      checklists: [{
        id: "KCI-1",
        orderId: "SO-1",
        salesOrderItemId: "SOI-1",
        itemCode: "ITEM-1",
        itemName: "Test item",
        taskLabel: "Prepare",
        isRequired: true,
        isComplete: false,
        position: 2
      }]
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

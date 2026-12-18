import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

class FakeRedis {
  async set() {
    return "OK";
  }

  async eval() {
    return 1;
  }
}

test("order retries resolve existing references through preflight and ERPNext conflicts", async () => {
  const state = { lookups: [], createCalls: 0, availableQty: 0 };
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    let payload;

    if (url.pathname === "/api/resource/Item") {
      payload = {
        data: [{
          item_code: "Loyal Item",
          item_name: "Loyal Item",
          item_group: "SIDES & SNACKS",
          standard_rate: 10000,
          description: "",
          image: null
        }]
      };
    } else if (url.pathname === "/api/resource/Bin") {
      payload = { data: [{ item_code: "Loyal Item", actual_qty: state.availableQty, reserved_qty: 0 }] };
    } else if (url.pathname === "/api/resource/Item%20Price") {
      payload = { data: [] };
    } else if (url.pathname === "/api/method/crispy_haven.api.get_order_by_client_reference") {
      const clientReference = url.searchParams.get("client_reference");
      state.lookups.push(clientReference);
      payload = {
        message: {
          order: [
            "recovery-reference-123",
            "upstream-replay-reference-123456",
            "upstream-conflict-reference-123456",
            "table-replay-reference-123456"
          ].includes(clientReference)
            ? {
                id: "SAL-ORD-EXISTING",
                public_order_ref: "public-ref-existing",
                order_type: clientReference === "table-replay-reference-123456" ? "Dine-in" : "Take-out",
                table_number: clientReference === "table-replay-reference-123456" ? "T07" : null,
                items: [{ item_code: "Loyal Item", quantity: 1 }],
                payment_status: "PAID",
                status: "Completed"
              }
            : null
        }
      };
    } else if (url.pathname === "/api/method/crispy_haven.api.create_order") {
      state.createCalls += 1;
      response.writeHead(417, { "content-type": "application/json" });
      response.end(JSON.stringify({
        exception: "frappe.exceptions.ValidationError: The client reference was already used for a different order request."
      }));
      return;
    } else {
      response.writeHead(404);
      response.end();
      return;
    }

    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(payload));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  process.env.ERPNEXT_URL = `http://127.0.0.1:${port}`;
  process.env.ERPNEXT_SITE = "isolated-test.local";
  process.env.ERPNEXT_API_KEY = "test-key";
  process.env.ERPNEXT_API_SECRET = "test-secret";
  process.env.JWT_SECRET = "test-jwt-secret";
  process.env.JWT_ISSUER = "m3-recovery-test";
  process.env.JWT_KEY = "m3-recovery-test";
  process.env.ERPNEXT_WAREHOUSE = "Main-Kitchen CH";

  try {
    const {
      CATEGORY_META,
      configureOrderLockRedis,
      createOrder,
      toPublicOrder
    } = await import("./order-service.js");
    assert.deepEqual(Object.keys(CATEGORY_META), [
      "BURGERS",
      "CHICKEN MEALS",
      "PORK MEALS",
      "BEEF MEALS",
      "PASTAS",
      "SIDES & SNACKS",
      "BEVERAGES/DRINKS",
      "DESSERTS"
    ]);
    configureOrderLockRedis(new FakeRedis());

    const retry = await createOrder({
      orderType: "take-out",
      items: [{ id: "Loyal Item", quantity: 1 }],
      clientRef: "recovery-reference-123"
    });
    assert.deepEqual(retry, {
      orderId: "public-ref-existing",
      publicOrderNumber: "public-ref-existing",
      paymentStatus: "PAID",
      fulfillmentStatus: "Completed"
    });
    assert.deepEqual(
      toPublicOrder({
        id: "SO-INTERNAL-001",
        public_order_ref: "opaque-public-ref",
        payment_status: "PENDING",
        status: "Awaiting Payment"
      }),
      {
        orderId: "opaque-public-ref",
        publicOrderNumber: "opaque-public-ref",
        displayOrderNumber: "001",
        paymentStatus: "PENDING",
        fulfillmentStatus: "Awaiting Payment"
      }
    );
    assert.deepEqual(
      toPublicOrder({
        id: "SAL-ORD-2026-NO-SEQUENCE",
        public_order_ref: "opaque-public-ref",
        payment_status: "PENDING",
        status: "Awaiting Payment"
      }),
      {
        orderId: "opaque-public-ref",
        publicOrderNumber: "opaque-public-ref",
        paymentStatus: "PENDING",
        fulfillmentStatus: "Awaiting Payment"
      }
    );
    assert.deepEqual(
      toPublicOrder({
        id: "SAL-ORD-2026-00005",
        public_order_ref: "opaque-public-ref",
        payment_status: "UNPAID",
        status: "Awaiting Payment",
        table_number: "T07",
        total: "39.00",
        currency: "PHP"
      }),
      {
        orderId: "opaque-public-ref",
        publicOrderNumber: "opaque-public-ref",
        displayOrderNumber: "00005",
        tableNumber: "T07",
        total: 39,
        currency: "PHP",
        paymentStatus: "UNPAID",
        fulfillmentStatus: "Awaiting Payment"
      }
    );
    assert.throws(
      () => toPublicOrder({ id: "SO-INTERNAL-001" }),
      /public order reference/
    );

    await assert.rejects(
      createOrder({
        orderType: "take-out",
        items: [{ id: "Loyal Item", quantity: 1 }],
        clientRef: "new-reference-123456"
      }),
      (error) => error.status === 409 && error.message === "Insufficient stock for Loyal Item."
    );
    await assert.rejects(
      createOrder({
        orderType: "dine-in",
        items: [{ id: "Loyal Item", quantity: 1 }],
        clientRef: "recovery-reference-123"
      }),
      (error) =>
        error.status === 409 &&
        error.code === "IDEMPOTENCY_CONFLICT" &&
        /different order request/.test(error.message)
    );

    state.availableQty = 0;
    await assert.rejects(
      createOrder({
        orderType: "dine-in",
        tableNumber: "A07",
        items: [{ id: "Loyal Item", quantity: 1 }],
        clientRef: "invalid-table-prefix-123456"
      }),
      (error) => error.status === 400 && /format T07/.test(error.message)
    );

    const tableReplay = await createOrder({
      orderType: "dine-in",
      tableNumber: "t07",
      items: [{ id: "Loyal Item", quantity: 1 }],
      clientRef: "table-replay-reference-123456"
    });
    assert.equal(tableReplay.tableNumber, "T07");
    assert.equal(tableReplay.orderId, "public-ref-existing");
    await assert.rejects(
      createOrder({
        orderType: "dine-in",
        tableNumber: "T08",
        items: [{ id: "Loyal Item", quantity: 1 }],
        clientRef: "table-replay-reference-123456"
      }),
      (error) => error.status === 409 && error.code === "IDEMPOTENCY_CONFLICT"
    );

    state.availableQty = 10;
    const upstreamReplay = await createOrder({
      orderType: "take-out",
      items: [{ id: "Loyal Item", quantity: 1 }],
      clientRef: "upstream-replay-reference-123456"
    });
    assert.deepEqual(upstreamReplay, {
      orderId: "public-ref-existing",
      publicOrderNumber: "public-ref-existing",
      paymentStatus: "PAID",
      fulfillmentStatus: "Completed"
    });

    await assert.rejects(
      createOrder({
        orderType: "dine-in",
        items: [{ id: "Loyal Item", quantity: 1 }],
        clientRef: "upstream-conflict-reference-123456"
      }),
      (error) =>
        error.status === 409 &&
        error.code === "IDEMPOTENCY_CONFLICT" &&
        /different order request/.test(error.message)
    );

    assert.deepEqual(state.lookups, [
      "recovery-reference-123",
      "new-reference-123456",
      "recovery-reference-123",
      "table-replay-reference-123456",
      "table-replay-reference-123456",
      "upstream-replay-reference-123456",
      "upstream-conflict-reference-123456"
    ]);
    assert.equal(state.createCalls, 2);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

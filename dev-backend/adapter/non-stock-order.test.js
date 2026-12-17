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

test("non-stock menu items can be ordered without stock seeding", async () => {
  const state = { createCalls: 0, createPayload: null };
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    let payload;

    if (url.pathname === "/api/resource/Item") {
      payload = {
        data: [
          {
            item_code: "SYNTHETIC-NON-STOCK",
            item_name: "Synthetic Non-Stock Meal",
            item_group: "SIDES & SNACKS",
            standard_rate: 125,
            description: "Disposable test fixture",
            image: null,
            is_stock_item: 0
          },
          {
            item_code: "SYNTHETIC-STOCKED-OUT",
            item_name: "Synthetic Stocked-Out Meal",
            item_group: "SIDES & SNACKS",
            standard_rate: 100,
            description: "Disposable test fixture",
            image: null,
            is_stock_item: 1
          }
        ]
      };
    } else if (url.pathname === "/api/resource/Bin") {
      payload = { data: [{ item_code: "SYNTHETIC-STOCKED-OUT", actual_qty: 0, reserved_qty: 0 }] };
    } else if (url.pathname === "/api/resource/Item%20Price") {
      payload = { data: [] };
    } else if (url.pathname === "/api/method/crispy_haven.api.get_order_by_client_reference") {
      payload = { message: { order: null } };
    } else if (url.pathname === "/api/method/crispy_haven.api.create_order") {
      state.createCalls += 1;
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        state.createPayload = JSON.parse(body);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          message: {
            id: "SO-SYNTHETIC-NON-STOCK",
            public_order_ref: "opaque-synthetic-reference",
            payment_status: "PENDING",
            status: "Awaiting Payment"
          }
        }));
      });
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
  process.env.ERPNEXT_SITE = "isolated-non-stock-test.local";
  process.env.ERPNEXT_API_KEY = "test-key";
  process.env.ERPNEXT_API_SECRET = "test-secret";
  process.env.JWT_SECRET = "test-jwt-secret";
  process.env.JWT_ISSUER = "m5-non-stock-test";
  process.env.JWT_KEY = "m5-non-stock-test";
  process.env.ERPNEXT_WAREHOUSE = "Main-Kitchen CH";

  try {
    const {
      configureOrderLockRedis,
      createOrder,
      readMenu
    } = await import("./order-service.js");
    configureOrderLockRedis(new FakeRedis());

    const { menu } = await readMenu();
    const nonStock = menu.find((item) => item.id === "SYNTHETIC-NON-STOCK");
    const stockedOut = menu.find((item) => item.id === "SYNTHETIC-STOCKED-OUT");
    assert.equal(nonStock.inStock, true);
    assert.equal(nonStock.qtyAvailable, null);
    assert.equal(stockedOut.inStock, false);
    assert.equal(stockedOut.qtyAvailable, 0);

    const created = await createOrder({
      orderType: "take-out",
      items: [{ id: "SYNTHETIC-NON-STOCK", quantity: 2 }],
      clientRef: "non-stock-reference-001"
    });
    assert.deepEqual(created, {
      orderId: "opaque-synthetic-reference",
      publicOrderNumber: "opaque-synthetic-reference",
      paymentStatus: "PENDING",
      fulfillmentStatus: "Awaiting Payment"
    });
    assert.equal(state.createCalls, 1);
    assert.deepEqual(state.createPayload.items, [
      { item_code: "SYNTHETIC-NON-STOCK", qty: 2 }
    ]);

    await assert.rejects(
      createOrder({
        orderType: "take-out",
        items: [{ id: "SYNTHETIC-STOCKED-OUT", quantity: 1 }],
        clientRef: "stocked-out-reference-001"
      }),
      (error) => error.status === 409 && /Insufficient stock/.test(error.message)
    );
    assert.equal(state.createCalls, 1);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

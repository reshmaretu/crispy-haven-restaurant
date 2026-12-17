import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

test("offline sync allows creation but blocks edit and void pending permission verification", async () => {
  const requests = [];
  let upstreamStatus = 200;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({
      headers: request.headers,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8"))
    });
    response.writeHead(upstreamStatus, { "content-type": "application/json" });
    response.end(JSON.stringify({
      message: {
        operation_id: "offline-create-001",
        device_id: "device-kiosk-001",
        operation_type: "create",
        status: "Committed",
        replayed: false,
        order: {
          id: "SO-INTERNAL-001",
          public_order_ref: "opaque-order-001",
          payment_status: "PENDING",
          status: "Awaiting Payment"
        }
      }
    }));
  });

  await listen(server);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  process.env.ERPNEXT_URL = `http://127.0.0.1:${address.port}`;
  process.env.ERPNEXT_SITE = "offline-test.local";
  process.env.ERPNEXT_API_KEY = "offline-test-key";
  process.env.ERPNEXT_API_SECRET = "offline-test-secret";
  process.env.JWT_SECRET = "offline-test-jwt-secret";

  try {
    const { syncOfflineOperation } = await import("./order-service.js");
    const createResult = await syncOfflineOperation({
      operationId: "offline-create-001",
      deviceId: "device-kiosk-001",
      operation: "create",
      payload: {
        orderType: "take-out",
        clientRef: "offline-client-001",
        items: [{ id: "ITEM-1", quantity: 1 }]
      }
    });
    assert.equal(createResult.status, "COMMITTED");
    assert.equal(createResult.order.orderId, "opaque-order-001");
    assert.equal(createResult.order.paymentStatus, "PENDING");
    assert.equal(requests[0].headers.authorization, "token offline-test-key:offline-test-secret");
    assert.equal(requests[0].headers.cookie, undefined);
    assert.deepEqual(requests[0].body, {
      operation_id: "offline-create-001",
      device_id: "device-kiosk-001",
      operation_type: "create",
      payload: {
        order_type: "Take-out",
        client_reference: "offline-client-001",
        items: [{ item_code: "ITEM-1", qty: 1 }]
      }
    });

    await assert.rejects(
      syncOfflineOperation({
        operationId: "offline-payment-001",
        deviceId: "device-kiosk-001",
        operation: "payment",
        payload: {}
      }),
      (error) => error.status === 400
    );
    assert.equal(requests.length, 1);

    await assert.rejects(
      syncOfflineOperation({
        operationId: "offline-edit-001",
        deviceId: "device-cashier-001",
        operation: "edit",
        payload: { orderId: "opaque-order-001", items: [{ id: "ITEM-1", quantity: 2 }] }
      }, { username: "kitchen@example.test", role: "kitchen_staff" }),
      (error) => error.status === 403
    );
    assert.equal(requests.length, 1);

    for (const operation of ["edit", "void"]) {
      await assert.rejects(
        syncOfflineOperation({
          operationId: `offline-${operation}-002`,
          deviceId: "device-cashier-001",
          operation,
          payload: { orderId: "opaque-order-001" }
        }, {
          username: "cashier@example.test",
          role: "cashier",
          frappeSessionCookie: "sid=cashier-session"
        }),
        (error) =>
          error.status === 403 &&
          error.code === "OFFLINE_EDIT_VOID_BLOCKED"
      );
    }
    assert.equal(requests.length, 1);

    upstreamStatus = 503;
    const { offlineOperationHandler } = await import("./routes/orders.js");
    const response = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      }
    };
    await offlineOperationHandler({
      body: {
        operationId: "offline-create-002",
        deviceId: "device-kiosk-001",
        operation: "create",
        payload: {
          orderType: "take-out",
          clientRef: "offline-client-002",
          items: [{ id: "ITEM-1", quantity: 1 }]
        }
      },
      user: null
    }, response);
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.body.error, {
      code: "DEPENDENCY_UNAVAILABLE",
      message: "The operation outcome is unknown. Retry with the same operationId, deviceId, and payload.",
      details: {
        operationId: "offline-create-002",
        deviceId: "device-kiosk-001",
        status: "OUTCOME_UNKNOWN",
        retryWithSameOperation: true
      }
    });
  } finally {
    await close(server);
  }
});

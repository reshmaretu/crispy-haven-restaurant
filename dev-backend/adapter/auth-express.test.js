import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { test } from "node:test";
import { auth, roles } from "./auth.js";
import {
  configureFrappeSessionStore
} from "./frappe-session-store.js";
import {
  configureOrderLockRedis,
  payOrder,
  updateOrder
} from "./order-service.js";
import { configureRequestLimitRedis } from "./request-limits.js";
import {
  login,
  logout,
  refresh
} from "./routes/auth.js";

class FakeRedis {
  values = new Map();

  async set(key, value) {
    this.values.set(key, value);
  }

  async get(key) {
    return this.values.get(key) || null;
  }

  async expire(key) {
    return this.values.has(key) ? 1 : 0;
  }

  async del(key) {
    return this.values.delete(key) ? 1 : 0;
  }

  async eval() {
    return [1, 0];
  }
}

function frappeResponse(status, data = {}, sid = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: {
      getSetCookie: () => status === 200 && sid
        ? [`sid=${sid}; Path=/; HttpOnly`]
        : []
    },
    json: async () => data
  };
}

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

test("Express auth-route harness mirrors canonical login, refresh, and logout registration", async () => {
  const redis = new FakeRedis();
  configureFrappeSessionStore(redis);
  configureRequestLimitRedis(new FakeRedis());
  configureOrderLockRedis({
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    }
  });
  const originalFetch = globalThis.fetch;
  const frappeRequests = [];
  globalThis.fetch = async (url, options = {}) => {
    const parsedUrl = new URL(String(url));
    frappeRequests.push({ url: parsedUrl, options });

    if (parsedUrl.pathname === "/api/method/login") {
      const { usr } = JSON.parse(options.body);
      const sid = usr === "cashier@example.com"
        ? "cashier-session-secret"
        : usr === "admin@example.com"
          ? "admin-session-secret"
          : "staff-session-secret";
      return frappeResponse(200, {}, sid);
    }
    if (parsedUrl.pathname === "/api/resource/User/staff%40example.com") {
      return frappeResponse(200, {
        data: {
          name: "staff@example.com",
          full_name: "Kitchen Staff",
          roles: [{ role: "Kitchen Staff" }]
        }
      });
    }
    if (parsedUrl.pathname === "/api/resource/User/cashier%40example.com") {
      return frappeResponse(200, {
        data: {
          name: "cashier@example.com",
          full_name: "Cashier",
          roles: [{ role: "Cashier" }]
        }
      });
    }
    if (parsedUrl.pathname === "/api/resource/User/admin%40example.com") {
      return frappeResponse(200, {
        data: {
          name: "admin@example.com",
          full_name: "Application Admin",
          roles: [{ role: "Crispy Haven Application Admin" }]
        }
      });
    }
    if (parsedUrl.pathname === "/api/method/crispy_haven.api.get_adapter_roles") {
      const cookie = options.headers?.Cookie;
      const roles = cookie === "sid=cashier-session-secret"
        ? ["Cashier"]
        : cookie === "sid=admin-session-secret"
          ? ["Crispy Haven Application Admin"]
          : ["Kitchen Staff"];
      return frappeResponse(200, { message: roles });
    }
    if (parsedUrl.pathname === "/api/method/logout") {
      return frappeResponse(200);
    }
    if (parsedUrl.pathname === "/api/method/crispy_haven.api.accept_order") {
      return frappeResponse(200, { message: { status: "Accepted" } });
    }
    if (parsedUrl.pathname === "/api/method/crispy_haven.api.record_payment") {
      return frappeResponse(200, {
        message: {
          sales_order: "SO-PAY",
          payment_status: "Confirmed",
          payment_method: "Cash",
          payment_entry: "ACC-PAY-TEST",
          payment_attempt: "ATT-PAY-TEST",
          amount: 10,
          cash_tendered: 10,
          change_due: 0,
          currency: "PHP",
          simulated: false,
          financial_settlement: "Advance"
        }
      });
    }
    throw new Error(`Unexpected mocked Frappe request: ${parsedUrl.pathname}`);
  };

  const app = express();
  app.use(express.json());
  app.post("/api/v1/auth/login", login);
  app.post("/api/v1/auth/refresh", auth(roles.authenticated), refresh);
  app.post("/api/v1/auth/logout", auth(roles.authenticated), logout);
  app.post("/api/v1/orders/pay", auth(["cashier"]), async (req, res) => {
    res.json(await payOrder(req.body || {}, req.user));
  });
  app.get("/api/v1/admin/overview", auth(roles.administrator), (req, res) => {
    res.json({ role: req.user.role });
  });
  app.patch("/api/v1/orders/:id", auth(), async (req, res) => {
    res.json({
      order: await updateOrder(req.params.id, req.body || {}, req.user)
    });
  });

  const server = createServer(app);
  const clientFetch = originalFetch;

  try {
    await listen(server);
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const loginResponse = await clientFetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "staff@example.com", password: "test-password" })
    });
    assert.equal(loginResponse.status, 200);
    const loginBody = await loginResponse.json();
    assert.ok(loginBody.token);
    assert.equal(JSON.stringify(loginBody).includes("staff-session-secret"), false);
    const staffRoleRequest = frappeRequests.find(({ url }) =>
      url.pathname === "/api/method/crispy_haven.api.get_adapter_roles"
    );
    assert.equal(staffRoleRequest.options.headers.Cookie, "sid=staff-session-secret");
    assert.equal(staffRoleRequest.options.headers.Authorization, undefined);

    const refreshResponse = await clientFetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${loginBody.token}` }
    });
    assert.equal(refreshResponse.status, 200);
    const refreshBody = await refreshResponse.json();
    assert.ok(refreshBody.token);
    assert.equal(JSON.stringify(refreshBody).includes("staff-session-secret"), false);

    const updateResponse = await clientFetch(`${baseUrl}/api/v1/orders/SO-TEST`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${refreshBody.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        fulfillmentStatus: "accepted",
        actor_user: "Administrator"
      })
    });
    assert.equal(updateResponse.status, 200);
    const orderRequest = frappeRequests.find(({ url }) =>
      url.pathname === "/api/method/crispy_haven.api.accept_order"
    );
    assert.equal(orderRequest.options.headers.Cookie, "sid=staff-session-secret");
    assert.equal(orderRequest.options.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(orderRequest.options.body), {
      sales_order: "SO-TEST",
      actor_user: "staff@example.com"
    });

    const deniedPaymentResponse = await clientFetch(`${baseUrl}/api/v1/orders/pay`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${refreshBody.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        order_id: "SO-PAY",
        payment_type: "Cash",
        cash_tendered: 10,
        cash_received_confirmed: true,
        idempotency_key: "kitchen-denied-0001"
      })
    });
    assert.equal(deniedPaymentResponse.status, 403);
    assert.equal(
      frappeRequests.some(({ url }) =>
        url.pathname === "/api/method/crispy_haven.api.record_payment"
      ),
      false
    );

    const cashierLoginResponse = await clientFetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "cashier@example.com", password: "test-password" })
    });
    assert.equal(cashierLoginResponse.status, 200);
    const cashierLoginBody = await cashierLoginResponse.json();
    assert.equal(cashierLoginBody.user.role, "cashier");
    const cashierRoleRequest = frappeRequests.find(({ url, options }) =>
      url.pathname === "/api/method/crispy_haven.api.get_adapter_roles" &&
      options.headers?.Cookie === "sid=cashier-session-secret"
    );
    assert.equal(cashierRoleRequest.options.headers.Cookie, "sid=cashier-session-secret");
    assert.equal(cashierRoleRequest.options.headers.Authorization, undefined);

    const paymentResponse = await clientFetch(`${baseUrl}/api/v1/orders/pay`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cashierLoginBody.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        order_id: "SO-PAY",
        payment_type: "Cash",
        cash_tendered: 10,
        cash_received_confirmed: true,
        idempotency_key: "cash-session-0001",
        actor_user: "Administrator"
      })
    });
    assert.equal(paymentResponse.status, 200);
    const paymentBody = await paymentResponse.json();
    assert.equal(paymentBody.payment_status, "ADVANCE_CONFIRMED");
    const paymentRequest = frappeRequests.find(({ url }) =>
      url.pathname === "/api/method/crispy_haven.api.record_payment"
    );
    assert.equal(paymentRequest.options.headers.Cookie, "sid=cashier-session-secret");
    assert.equal(paymentRequest.options.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(paymentRequest.options.body), {
      sales_order: "SO-PAY",
      payment_method: "Cash",
      idempotency_key: "cash-session-0001",
      actor_user: "cashier@example.com",
      cash_tendered: 10,
      cash_received_confirmed: true,
      discount_type: "NONE",
      discount_id_number: "",
      discount_id_verified: false
    });

    const logoutResponse = await clientFetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${refreshBody.token}` }
    });
    assert.equal(logoutResponse.status, 200);
    const logoutRequest = frappeRequests.find(({ url }) =>
      url.pathname === "/api/method/logout"
    );
    assert.equal(logoutRequest.options.headers.Cookie, "sid=staff-session-secret");

    const revokedRefreshResponse = await clientFetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${refreshBody.token}` }
    });
    assert.equal(revokedRefreshResponse.status, 401);

    const adminLoginResponse = await clientFetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin@example.com", password: "test-password" })
    });
    assert.equal(adminLoginResponse.status, 200);
    const adminLoginBody = await adminLoginResponse.json();
    assert.equal(adminLoginBody.user.role, "administrator");

    const adminOverviewResponse = await clientFetch(`${baseUrl}/api/v1/admin/overview`, {
      headers: { Authorization: `Bearer ${adminLoginBody.token}` }
    });
    assert.equal(adminOverviewResponse.status, 200);
    assert.deepEqual(await adminOverviewResponse.json(), { role: "administrator" });

    const adminPaymentResponse = await clientFetch(`${baseUrl}/api/v1/orders/pay`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminLoginBody.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ order_id: "SO-PAY", payment_type: "Cash" })
    });
    assert.equal(adminPaymentResponse.status, 403);

    const adminRefreshResponse = await clientFetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminLoginBody.token}` }
    });
    assert.equal(adminRefreshResponse.status, 200);
    const adminRefreshBody = await adminRefreshResponse.json();

    const adminLogoutResponse = await clientFetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminRefreshBody.token}` }
    });
    assert.equal(adminLogoutResponse.status, 200);
    const adminLogoutRequest = frappeRequests.find(({ url, options }) =>
      url.pathname === "/api/method/logout" &&
      options.headers?.Cookie === "sid=admin-session-secret"
    );
    assert.equal(adminLogoutRequest.options.headers.Cookie, "sid=admin-session-secret");

    const revokedAdminRefresh = await clientFetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminRefreshBody.token}` }
    });
    assert.equal(revokedAdminRefresh.status, 401);
  } finally {
    globalThis.fetch = originalFetch;
    await close(server);
  }
});

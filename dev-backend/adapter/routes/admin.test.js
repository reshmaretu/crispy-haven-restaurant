import test from "node:test";
import assert from "node:assert/strict";
import { getAdminOverview } from "./admin.js";

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
}

test("admin overview uses the authenticated Frappe session and returns the approved projection", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({ message: { orders: { total: 3 }, recentOrders: [] } }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const res = responseRecorder();
    await getAdminOverview({ user: { frappeSessionCookie: "sid=admin-session" } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { orders: { total: 3 }, recentOrders: [] });
    assert.match(request.url, /crispy_haven\.api\.get_application_admin_overview$/);
    assert.equal(request.options.headers.Cookie, "sid=admin-session");
    assert.equal(request.options.headers.Authorization, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("admin overview fails closed when ERPNext denies the application role", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ exception: "frappe.exceptions.PermissionError" }), {
    status: 403, headers: { "content-type": "application/json" }
  });
  try {
    const res = responseRecorder();
    await getAdminOverview({ user: { frappeSessionCookie: "sid=not-admin" } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error.code, "FORBIDDEN");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { callCrispyHaven } from "./erpnext.js";

test("actor-bound Frappe calls use the authenticated user's cookie, not the service token", async () => {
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
    await callCrispyHaven(
      "accept_order",
      { sales_order: "SO-TEST", actor_user: "staff@example.com" },
      "POST",
      "sid=frappe-session"
    );
    assert.equal(request.options.headers.Cookie, "sid=frappe-session");
    assert.equal(request.options.headers.Authorization, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Frappe permission errors retain their business message for domain mapping", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    statusText: "FORBIDDEN",
    json: async () => ({
      exc_type: "PermissionError",
      message: "FORBIDDEN",
      _server_messages: JSON.stringify([
        JSON.stringify({
          message: "The demo payment capability is invalid, expired, or already revoked."
        })
      ])
    })
  });

  try {
    await assert.rejects(
      callCrispyHaven("submit_demo_payment_result", {
        payment_attempt: "PA-DEMO",
        demo_capability: "revoked-capability"
      }),
      (error) => {
        assert.equal(error.status, 403);
        assert.match(error.message, /demo payment capability/i);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

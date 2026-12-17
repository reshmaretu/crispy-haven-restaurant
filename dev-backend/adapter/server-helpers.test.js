import assert from "node:assert/strict";
import test from "node:test";

import { sendError } from "./server-helpers.js";

function response() {
  return {
    statusCode: null,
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
}

test("sendError applies the shared API status-code vocabulary", () => {
  const cases = [
    [401, "AUTHENTICATION_FAILED", "AUTHENTICATION_REQUIRED"],
    [403, "ROLE_FORBIDDEN", "FORBIDDEN"],
    [404, "MENU_ITEM_NOT_FOUND", "NOT_FOUND"],
    [409, "CONFLICT", "STATE_CONFLICT"],
    [422, "ORDER_QUERY_INVALID", "INVALID_REQUEST"],
    [429, "AUTHENTICATED_RATE_LIMIT", "RATE_LIMITED"],
    [503, "SESSION_STORE_UNAVAILABLE", "DEPENDENCY_UNAVAILABLE"]
  ];

  for (const [status, code, expectedCode] of cases) {
    const res = response();
    sendError(res, status, "Generic message.", {}, code);
    assert.equal(res.statusCode, status);
    assert.deepEqual(res.body, {
      error: { code: expectedCode, message: "Generic message." }
    });
  }
});

test("sendError preserves the explicitly approved authentication and conflict exceptions", () => {
  for (const [status, code] of [
    [401, "INVALID_CAPABILITY"],
    [409, "IDEMPOTENCY_CONFLICT"],
    [409, "ATTEMPT_CONFLICT"]
  ]) {
    const res = response();
    sendError(res, status, "Generic message.", {}, code);
    assert.equal(res.body.error.code, code);
  }
});

test("sendError preserves operation-specific codes outside the shared status map", () => {
  const res = response();
  sendError(res, 502, "Upstream failure.", {}, "ORDERS_QUERY_FAILED");
  assert.equal(res.body.error.code, "ORDERS_QUERY_FAILED");
});

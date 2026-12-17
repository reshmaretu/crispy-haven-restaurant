import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTHENTICATED_REQUEST_BURST,
  AUTHENTICATED_REQUEST_RATE_PER_MINUTE,
  LOGIN_FAILURE_LIMIT,
  LOGIN_WINDOW_MS,
  configureRequestLimitRedis,
  consumeAuthenticatedRequest,
  releaseLoginAttempt,
  reserveLoginAttempt
} from "./request-limits.js";

test("login limits reserve account and IP failures without exposing identifiers in Redis keys", async () => {
  const calls = [];
  configureRequestLimitRedis({
    async eval(...args) {
      calls.push(args);
      return [1, 0];
    }
  });

  const attempt = await reserveLoginAttempt("Staff@Example.Test", "192.0.2.1");
  assert.equal(attempt.allowed, true);
  assert.equal(attempt.keys.length, 2);
  assert.equal(attempt.keys.some((key) => key.includes("Staff@Example.Test")), false);
  assert.equal(attempt.keys.some((key) => key.includes("192.0.2.1")), false);
  assert.equal(calls[0][1], 2);
  assert.equal(calls[0][4], LOGIN_WINDOW_MS);
  assert.equal(calls[0][5], LOGIN_FAILURE_LIMIT);

  await releaseLoginAttempt(attempt);
  assert.equal(calls[1][1], 2);
  assert.equal(calls[1][4], attempt.member);
});

test("authenticated API limits use the selected subject token bucket", async () => {
  let call;
  configureRequestLimitRedis({
    async eval(...args) {
      call = args;
      return [0, 500];
    }
  });

  const result = await consumeAuthenticatedRequest("staff@example.test");
  assert.deepEqual(result, { allowed: false, retryAfterSeconds: 1 });
  assert.equal(call[1], 1);
  assert.match(call[2], /^ch:authenticated-rate:[a-f0-9]{64}$/);
  assert.equal(call[3], AUTHENTICATED_REQUEST_BURST);
  assert.equal(call[4], 60_000 / AUTHENTICATED_REQUEST_RATE_PER_MINUTE);
});

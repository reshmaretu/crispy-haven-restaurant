import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  configureFrappeSessionStore,
  deleteFrappeSession,
  FRAPPE_SESSION_TTL_SECONDS,
  getFrappeSession,
  getFrappeSessionState,
  saveFrappeSession
} from "./frappe-session-store.js";

class FakeRedis {
  values = new Map();

  async set(key, value, expiryMode, ttl) {
    assert.equal(expiryMode, "EX");
    assert.equal(ttl, FRAPPE_SESSION_TTL_SECONDS);
    this.values.set(key, value);
  }

  async get(key) {
    return this.values.get(key) || null;
  }

  async expire(key, ttl) {
    assert.equal(ttl, FRAPPE_SESSION_TTL_SECONDS);
    return this.values.has(key) ? 1 : 0;
  }

  async del(key) {
    return this.values.delete(key) ? 1 : 0;
  }
}

let redis;
beforeEach(() => {
  redis = new FakeRedis();
  configureFrappeSessionStore(redis);
});

test("stores per-user Frappe cookies with a bounded TTL and removes them on logout", async () => {
  const createdAt = Date.now();
  await saveFrappeSession("opaque-session", "sid=frappe-secret", createdAt);
  assert.equal(await getFrappeSession("opaque-session"), "sid=frappe-secret");
  assert.deepEqual(await getFrappeSessionState("opaque-session"), {
    cookie: "sid=frappe-secret",
    createdAt
  });
  assert.equal(await deleteFrappeSession("opaque-session"), 1);
  assert.equal(await getFrappeSession("opaque-session"), null);
});

test("connects the lazy Redis client before the first session command", async () => {
  const client = new FakeRedis();
  client.status = "wait";
  client.connectCalls = 0;
  client.connect = async function () {
    this.connectCalls += 1;
    this.status = "ready";
  };
  configureFrappeSessionStore(client);

  await saveFrappeSession("lazy-session", "sid=frappe-secret");
  assert.equal(await getFrappeSession("lazy-session"), "sid=frappe-secret");
  assert.equal(client.connectCalls, 1);
});

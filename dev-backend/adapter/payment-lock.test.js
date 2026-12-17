import assert from "node:assert/strict";
import test from "node:test";
import {
  OrderLockBusyError,
  OrderLockOutcomeUnknownError,
  withDistributedOrderLock
} from "./payment-lock.js";

class FakeRedis {
  value = null;

  async set(_key, token) {
    if (this.value) return null;
    this.value = token;
    return "OK";
  }

  async eval(_script, _keyCount, _key, token) {
    if (this.value !== token) return 0;
    this.value = null;
    return 1;
  }
}

test("distributed order lock rejects a concurrent holder and releases after completion", async () => {
  const redis = new FakeRedis();
  let releaseCallback;
  const first = withDistributedOrderLock(redis, "1052", () => new Promise((resolve) => { releaseCallback = resolve; }));

  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(withDistributedOrderLock(redis, "1052", async () => {}), OrderLockBusyError);
  releaseCallback("done");
  assert.equal(await first, "done");
  assert.equal(await withDistributedOrderLock(redis, "1052", async () => "next"), "next");
});

test("lost order-lock lease reports an unknown outcome instead of a retryable failure", async () => {
  const redis = {
    async set() { return "OK"; },
    async eval() { return 0; }
  };

  await assert.rejects(
    withDistributedOrderLock(redis, "payment-order-1", async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return "ERPNext may have committed";
    }, {
      ttlMs: 100,
      renewMs: 1
    }),
    OrderLockOutcomeUnknownError
  );
});

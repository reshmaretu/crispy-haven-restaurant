import { randomUUID } from "node:crypto";

const EXTEND_LOCK = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
const RELEASE_LOCK = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export class OrderLockOutcomeUnknownError extends Error {
  constructor() {
    super("The order lock was lost after the operation may have completed. Reconcile the original operation before retrying.");
    this.name = "OrderLockOutcomeUnknownError";
  }
}

export class OrderLockBusyError extends Error {
  constructor() {
    super("This order is being updated. Try again in a moment.");
    this.name = "OrderLockBusyError";
  }
}

export async function withDistributedOrderLock(redis, orderId, callback, { ttlMs = 120_000, renewMs = 30_000 } = {}) {
  const key = `crispy-haven:order-lock:${orderId}`;
  const token = randomUUID();
  const acquired = await redis.set(key, token, "PX", ttlMs, "NX");
  if (acquired !== "OK") throw new OrderLockBusyError();

  let leaseLost = false;
  const renewal = setInterval(async () => {
    try {
      if (await redis.eval(EXTEND_LOCK, 1, key, token, ttlMs) !== 1) leaseLost = true;
    } catch {
      leaseLost = true;
    }
  }, renewMs);
  renewal.unref?.();

  try {
    const result = await callback();
    if (leaseLost) throw new OrderLockOutcomeUnknownError();
    return result;
  } finally {
    clearInterval(renewal);
    await redis.eval(RELEASE_LOCK, 1, key, token).catch(() => {});
  }
}
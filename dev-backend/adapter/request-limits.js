import { createHash, randomUUID } from "node:crypto";

export const LOGIN_FAILURE_LIMIT = 5;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const AUTHENTICATED_REQUEST_RATE_PER_MINUTE = 120;
export const AUTHENTICATED_REQUEST_BURST = 30;

const RESERVE_LOGIN_ATTEMPT = `
local nowParts = redis.call("TIME")
local now = nowParts[1] * 1000 + math.floor(nowParts[2] / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local member = ARGV[3]
for _, key in ipairs(KEYS) do
  redis.call("ZREMRANGEBYSCORE", key, "-inf", now - window)
  if redis.call("ZCARD", key) >= limit then
    local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
    return {0, math.max(1, tonumber(oldest[2]) + window - now)}
  end
end
for _, key in ipairs(KEYS) do
  redis.call("ZADD", key, now, member)
  redis.call("PEXPIRE", key, window)
end
return {1, 0}
`;

const RELEASE_LOGIN_ATTEMPT = `
for _, key in ipairs(KEYS) do
  redis.call("ZREM", key, ARGV[1])
  if redis.call("ZCARD", key) == 0 then redis.call("DEL", key) end
end
return 1
`;

const CONSUME_AUTHENTICATED_REQUEST = `
local nowParts = redis.call("TIME")
local now = nowParts[1] * 1000 + math.floor(nowParts[2] / 1000)
local capacity = tonumber(ARGV[1])
local refillMs = tonumber(ARGV[2])
local tokens = tonumber(redis.call("HGET", KEYS[1], "tokens")) or capacity
local last = tonumber(redis.call("HGET", KEYS[1], "updated")) or now
tokens = math.min(capacity, tokens + math.max(0, now - last) / refillMs)
if tokens < 1 then
  redis.call("HSET", KEYS[1], "tokens", tokens, "updated", now)
  redis.call("PEXPIRE", KEYS[1], capacity * refillMs * 2)
  return {0, math.ceil((1 - tokens) * refillMs)}
end
tokens = tokens - 1
redis.call("HSET", KEYS[1], "tokens", tokens, "updated", now)
redis.call("PEXPIRE", KEYS[1], capacity * refillMs * 2)
return {1, 0}
`;

let redis = null;

export function configureRequestLimitRedis(client) {
  redis = client;
}

export async function reserveLoginAttempt(username, ipAddress) {
  const keys = [
    `ch:login-failures:account:${digest(String(username || "").trim().toLowerCase())}`,
    `ch:login-failures:ip:${digest(String(ipAddress || "unknown"))}`
  ];
  const member = randomUUID();
  const result = await requireRedis().eval(
    RESERVE_LOGIN_ATTEMPT,
    keys.length,
    ...keys,
    LOGIN_WINDOW_MS,
    LOGIN_FAILURE_LIMIT,
    member
  );
  const allowed = Number(result?.[0]) === 1;
  return {
    allowed,
    retryAfterSeconds: Math.max(1, Math.ceil(Number(result?.[1] || 0) / 1000)),
    keys,
    member
  };
}

export async function releaseLoginAttempt(attempt) {
  if (!attempt?.keys?.length || !attempt.member) {
    throw new TypeError("A reserved login attempt is required.");
  }
  await requireRedis().eval(
    RELEASE_LOGIN_ATTEMPT,
    attempt.keys.length,
    ...attempt.keys,
    attempt.member
  );
}

export async function consumeAuthenticatedRequest(subject) {
  const result = await requireRedis().eval(
    CONSUME_AUTHENTICATED_REQUEST,
    1,
    `ch:authenticated-rate:${digest(String(subject || ""))}`,
    AUTHENTICATED_REQUEST_BURST,
    60_000 / AUTHENTICATED_REQUEST_RATE_PER_MINUTE
  );
  return {
    allowed: Number(result?.[0]) === 1,
    retryAfterSeconds: Math.max(1, Math.ceil(Number(result?.[1] || 0) / 1000))
  };
}

function requireRedis() {
  if (!redis) throw new Error("The shared request-limit Redis client is not configured.");
  return redis;
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

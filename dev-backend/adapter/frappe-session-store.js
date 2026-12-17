import Redis from "ioredis";
import { redisUrl } from "./config.js";

export const FRAPPE_SESSION_TTL_SECONDS = 12 * 60 * 60;

let redis = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false
});
let connectionPromise = null;

redis.on("error", (error) => console.error("[frappe-session]", error.message));

export function configureFrappeSessionStore(client) {
  redis = client;
  connectionPromise = null;
}

export async function saveFrappeSession(sessionId, cookie, createdAt = Date.now()) {
  await ensureConnected();
  return redis.set(
    `ch:frappe-session:${sessionId}`,
    JSON.stringify({ cookie, createdAt }),
    "EX",
    FRAPPE_SESSION_TTL_SECONDS
  );
}

export async function getFrappeSession(sessionId) {
  const session = await getFrappeSessionState(sessionId);
  return session?.cookie || null;
}

export async function getFrappeSessionState(sessionId) {
  await ensureConnected();
  const value = await redis.get(`ch:frappe-session:${sessionId}`);
  if (!value) return null;
  let session;
  try {
    session = JSON.parse(value);
  } catch (error) {
    throw new Error("The stored Frappe session record is invalid.", { cause: error });
  }
  if (
    !session ||
    typeof session.cookie !== "string" ||
    !session.cookie.startsWith("sid=") ||
    !Number.isSafeInteger(session.createdAt)
  ) {
    throw new Error("The stored Frappe session record is invalid.");
  }
  return session;
}

export async function deleteFrappeSession(sessionId) {
  await ensureConnected();
  return redis.del(`ch:frappe-session:${sessionId}`);
}

export async function closeFrappeSessionStore() {
  if (typeof redis.quit === "function") await redis.quit();
}

async function ensureConnected() {
  if (redis.status !== "wait") return;
  if (!connectionPromise) {
    connectionPromise = redis.connect().catch((error) => {
      connectionPromise = null;
      throw error;
    });
  }
  await connectionPromise;
}

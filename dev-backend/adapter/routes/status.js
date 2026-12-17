import { getPublicStatusSnapshot } from "../order-service.js";
import { fail, HttpError, sendError } from "../server-helpers.js";

const PUBLIC_CATEGORIES = new Set(["PAYMENT", "PREPARING", "READY"]);
const SSE_LIMIT_PER_IP = 3;
const SSE_LIMIT_TOTAL = 100;
const STATUS_SNAPSHOT_LIMIT_PER_IP = 60;
const STATUS_RATE_WINDOW_MS = 60_000;
const STATUS_POLL_INTERVAL_MS = 15_000;
const MAX_SNAPSHOT_AGE_MS = 5_000;
const activeStreamsByIp = new Map();
const snapshotRequestsByIp = new Map();
let activeStreamCount = 0;
let lastSnapshotRateSweep = 0;
let statusRedis = null;

export function configureStatusRedis(redis) {
  statusRedis = redis;
}

export async function getStatus(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!recordSnapshotRequest(req.ip || req.socket?.remoteAddress || "unknown")) {
    return sendError(
      res,
      429,
      "The public status request limit was reached.",
      {},
      "PUBLIC_STATUS_RATE_LIMIT"
    );
  }
  try {
    const snapshot = await readFreshSnapshot();
    return res.json({
      orders: snapshot.orders.map(({ publicOrderNumber, category, version }) => ({
        publicOrderNumber,
        category,
        version
      }))
    });
  } catch (error) {
    return fail(res, error, 503, "Public order status is unavailable.", "PUBLIC_STATUS_UNAVAILABLE");
  }
}

export async function getStatusEvents(req, res) {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  if (!reserveStream(ip)) {
    return sendError(
      res,
      429,
      "The status event connection limit was reached.",
      {},
      "STATUS_EVENT_LIMIT"
    );
  }

  let closed = false;
  let polling = false;
  let timer = null;
  const release = () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    const current = activeStreamsByIp.get(ip) || 0;
    if (current <= 1) activeStreamsByIp.delete(ip);
    else activeStreamsByIp.set(ip, current - 1);
    activeStreamCount -= 1;
  };

  res.on("close", release);
  req.on("aborted", release);
  res.setHeader("Cache-Control", "no-store");

  try {
    if (!statusRedis) throw new HttpError(503, "Status event service is unavailable.");
    let snapshot = await readFreshSnapshot();
    if (closed) return;
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    res.write("retry: 1000\n\n");

    let previous = new Map();
    for (const order of snapshot.orders) {
      if (closed) return;
      await writeStatusEvent(res, order, () => closed);
      previous.set(order.statusKey, order);
    }
    if (closed) return;

    timer = setInterval(async () => {
      if (closed || polling) return;
      polling = true;
      try {
        snapshot = await readFreshSnapshot();
        if (closed) return;
        const nextPrevious = new Map();
        for (const order of snapshot.orders) {
          const last = previous.get(order.statusKey);
          if (last && order.version <= last.version) {
            nextPrevious.set(order.statusKey, last);
            continue;
          }
          if (!last || order.version > last.version) {
            await writeStatusEvent(res, order, () => closed);
          }
          nextPrevious.set(order.statusKey, order);
        }
        previous = nextPrevious;
        if (!closed) res.write(": heartbeat\n\n");
      } catch (error) {
        console.error("[status-events] polling failed:", error.message);
        release();
        res.end();
      } finally {
        polling = false;
      }
    }, STATUS_POLL_INTERVAL_MS);
  } catch (error) {
    release();
    if (res.headersSent) {
      console.error("[status-events] stream setup failed:", error.message);
      return res.end();
    }
    return fail(res, error, 503, "Public order status is unavailable.", "STATUS_EVENTS_UNAVAILABLE");
  }
}

async function readFreshSnapshot() {
  const source = await getPublicStatusSnapshot();
  const generatedAt = Date.parse(source?.generated_at);
  const age = Date.now() - generatedAt;
  if (!Number.isFinite(generatedAt) || age < 0 || age > MAX_SNAPSHOT_AGE_MS) {
    throw new HttpError(503, "The public order status source is stale.");
  }
  if (!Array.isArray(source.orders)) {
    throw new HttpError(502, "The public order status response is invalid.");
  }

  return {
    orders: source.orders
      .filter((order) => PUBLIC_CATEGORIES.has(order?.category))
      .map((order) => {
        if (
          typeof order.public_order_number !== "string" ||
          !order.public_order_number ||
          typeof order.display_order_number !== "string" ||
          !/^\d+$/.test(order.display_order_number) ||
          !Number.isSafeInteger(order.version) ||
          order.version < 0
        ) {
          throw new HttpError(502, "The public order status response is invalid.");
        }
        return {
          statusKey: order.public_order_number,
          publicOrderNumber: order.display_order_number,
          category: order.category,
          version: order.version
        };
      })
  };
}

function reserveStream(ip) {
  const perIpCount = activeStreamsByIp.get(ip) || 0;
  if (perIpCount >= SSE_LIMIT_PER_IP || activeStreamCount >= SSE_LIMIT_TOTAL) return false;
  activeStreamsByIp.set(ip, perIpCount + 1);
  activeStreamCount += 1;
  return true;
}

function recordSnapshotRequest(ip) {
  const now = Date.now();
  const recent = (snapshotRequestsByIp.get(ip) || []).filter(
    (timestamp) => now - timestamp < STATUS_RATE_WINDOW_MS
  );
  if (recent.length >= STATUS_SNAPSHOT_LIMIT_PER_IP) {
    snapshotRequestsByIp.set(ip, recent);
    return false;
  }
  recent.push(now);
  snapshotRequestsByIp.set(ip, recent);
  if (
    snapshotRequestsByIp.size > 1_000 &&
    now - lastSnapshotRateSweep >= STATUS_RATE_WINDOW_MS
  ) {
    lastSnapshotRateSweep = now;
    for (const [key, timestamps] of snapshotRequestsByIp) {
      if (!timestamps.some((timestamp) => now - timestamp < STATUS_RATE_WINDOW_MS)) {
        snapshotRequestsByIp.delete(key);
      }
    }
  }
  return true;
}

async function writeStatusEvent(res, order, isClosed) {
  const eventId = await statusRedis.incr("crispy-haven:public-status:event-id");
  if (isClosed()) return;
  const event = {
    eventId: String(eventId),
    publicOrderNumber: order.publicOrderNumber,
    category: order.category,
    version: order.version
  };
  res.write(`id: ${event.eventId}\nevent: status\ndata: ${JSON.stringify(event)}\n\n`);
}

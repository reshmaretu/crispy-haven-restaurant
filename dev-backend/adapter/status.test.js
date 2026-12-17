import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  configureStatusRedis,
  getStatus,
  getStatusEvents
} from "./routes/status.js";

class MockResponse extends EventEmitter {
  constructor() {
    super();
    this.statusCode = 200;
    this.headers = {};
    this.chunks = [];
    this.body = null;
    this.headersSent = false;
  }

  status(code) {
    this.statusCode = code;
    return this;
  }

  setHeader(name, value) {
    this.headers[name] = value;
  }

  flushHeaders() {
    this.headersSent = true;
  }

  write(chunk) {
    this.headersSent = true;
    this.chunks.push(String(chunk));
    return true;
  }

  json(body) {
    this.body = body;
    return this;
  }

  end() {
    this.emit("close");
  }
}

class MockRedis {
  constructor() {
    this.eventId = 0;
  }

  async incr() {
    this.eventId += 1;
    return this.eventId;
  }
}

const originalFetch = globalThis.fetch;
const freshSnapshot = () => ({
  generated_at: new Date().toISOString(),
  orders: [
    {
      public_order_number: "opaque-1",
      display_order_number: "00009",
      category: "PREPARING",
      version: 3
    },
    {
      public_order_number: "opaque-terminal",
      display_order_number: "00010",
      category: "COMPLETED",
      version: 9
    }
  ]
});

function useSnapshot(snapshot) {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: snapshot })
  });
}

function request(ip = "127.0.0.1") {
  const req = new EventEmitter();
  req.ip = ip;
  return req;
}

test("public status returns only the approved fresh projection and disables caching", async () => {
  useSnapshot(freshSnapshot());
  const res = new MockResponse();

  try {
    await getStatus({}, res);
    assert.equal(res.headers["Cache-Control"], "no-store");
    assert.deepEqual(res.body, {
      orders: [{
        publicOrderNumber: "00009",
        category: "PREPARING",
        version: 3
      }]
    });
    assert.equal(JSON.stringify(res.body).includes("opaque-1"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("public status fails closed when the source snapshot is stale", async () => {
  useSnapshot({
    generated_at: new Date(Date.now() - 6_000).toISOString(),
    orders: []
  });
  const res = new MockResponse();

  try {
    await getStatus({}, res);
    assert.equal(res.statusCode, 503);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("public status fails closed when the source omits a valid display order number", async () => {
  useSnapshot({
    generated_at: new Date().toISOString(),
    orders: [{
      public_order_number: "opaque-ref",
      category: "READY",
      version: 1
    }]
  });
  const res = new MockResponse();

  try {
    await getStatus({}, res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.error.code, "PUBLIC_STATUS_UNAVAILABLE");
    assert.equal(res.body.orders, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("public status enforces the approved rolling per-IP request limit", async () => {
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: { generated_at: new Date().toISOString(), orders: [] }
      })
    };
  };

  try {
    for (let index = 0; index < 60; index += 1) {
      const res = new MockResponse();
      await getStatus(request("status-rate-limit-test"), res);
      assert.equal(res.statusCode, 200);
    }

    const limited = new MockResponse();
    await getStatus(request("status-rate-limit-test"), limited);
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.body.error.code, "RATE_LIMITED");
    assert.equal(fetchCount, 60);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("status events use global IDs and enforce three concurrent streams per IP", async () => {
  useSnapshot(freshSnapshot());
  configureStatusRedis(new MockRedis());
  const streams = [new MockResponse(), new MockResponse(), new MockResponse()];

  try {
    for (const res of streams) {
      await getStatusEvents(request(), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers["Cache-Control"], "no-store");
    }

    const eventLines = streams[0].chunks.join("").split("\n");
    const eventData = JSON.parse(eventLines.find((line) => line.startsWith("data: ")).slice(6));
    assert.deepEqual(eventData, {
      eventId: "1",
      publicOrderNumber: "00009",
      category: "PREPARING",
      version: 3
    });
    assert.equal(JSON.stringify(eventData).includes("opaque-1"), false);
    assert.equal(streams[0].chunks.join("").includes("opaque-terminal"), false);

    const rejected = new MockResponse();
    await getStatusEvents(request(), rejected);
    assert.equal(rejected.statusCode, 429);

    streams.forEach((res) => res.emit("close"));
  } finally {
    streams.forEach((res) => res.emit("close"));
    globalThis.fetch = originalFetch;
  }
});

test("status events advance on newer versions and ignore stale versions", async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalFetch = globalThis.fetch;
  const snapshots = [
    { public_order_number: "opaque-2", display_order_number: "00009", category: "PREPARING", version: 2 },
    { public_order_number: "opaque-2", display_order_number: "00009", category: "READY", version: 3 },
    { public_order_number: "opaque-2", display_order_number: "00009", category: "READY", version: 1 }
  ];
  let poll;
  globalThis.setInterval = (callback, delay) => {
    assert.equal(delay, 15_000);
    poll = callback;
    return 1;
  };
  globalThis.clearInterval = () => {};
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      message: {
        generated_at: new Date().toISOString(),
        orders: [snapshots.shift()]
      }
    })
  });
  configureStatusRedis(new MockRedis());
  const res = new MockResponse();

  try {
    await getStatusEvents(request("status-version-test"), res);
    await poll();
    await poll();

    const events = res.chunks
      .filter((chunk) => chunk.startsWith("id:"))
      .map((chunk) => JSON.parse(chunk.split("data: ")[1].trim()));
    assert.deepEqual(events, [
      {
        eventId: "1",
        publicOrderNumber: "00009",
        category: "PREPARING",
        version: 2
      },
      {
        eventId: "2",
        publicOrderNumber: "00009",
        category: "READY",
        version: 3
      }
    ]);
  } finally {
    res.emit("close");
    globalThis.fetch = originalFetch;
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

test("status events do not write after a client closes during event ID allocation", async () => {
  const originalFetch = globalThis.fetch;
  let resolveEventId;
  configureStatusRedis({
    incr: () => new Promise((resolve) => {
      resolveEventId = resolve;
    })
  });
  useSnapshot({
    generated_at: new Date().toISOString(),
    orders: [{
      public_order_number: "opaque-close",
      display_order_number: "00009",
      category: "PREPARING",
      version: 1
    }]
  });
  const res = new MockResponse();

  try {
    const setup = getStatusEvents(request("status-close-test"), res);
    while (!resolveEventId) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    res.emit("close");
    resolveEventId(1);
    await setup;

    assert.equal(res.chunks.some((chunk) => chunk.startsWith("id:")), false);
  } finally {
    res.emit("close");
    globalThis.fetch = originalFetch;
    configureStatusRedis(new MockRedis());
  }
});

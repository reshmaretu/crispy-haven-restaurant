import assert from "node:assert/strict";
import test from "node:test";
import {
  configureReadinessRedis,
  health,
  ready
} from "./routes/health.js";

function response() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test("liveness stays minimal while readiness checks ERPNext and Redis", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: "pong" })
  });
  configureReadinessRedis({ async ping() { return "PONG"; } });

  try {
    const liveResponse = response();
    health({}, liveResponse);
    assert.deepEqual(liveResponse.body, { ok: true });

    const readyResponse = response();
    await ready({}, readyResponse);
    assert.equal(readyResponse.statusCode, 200);
    assert.equal(readyResponse.headers["Cache-Control"], "no-store");
    assert.deepEqual(readyResponse.body, { ok: true });

    configureReadinessRedis({
      async ping() {
        throw new Error("Redis unavailable");
      }
    });
    const unavailableResponse = response();
    await ready({}, unavailableResponse);
    assert.equal(unavailableResponse.statusCode, 503);
    assert.deepEqual(unavailableResponse.body, { ok: false });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

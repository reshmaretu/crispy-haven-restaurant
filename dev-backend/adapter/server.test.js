import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Set environment variables before dynamic import so server.js
// initializes with a valid, owner-approved configuration.
process.env.APPROVED_IMAGE_PROXY_HOSTNAMES = "test-host";
process.env.ERPNEXT_FRONTEND_URL = "http://test-host:8080/";
process.env.ERPNEXT_API_KEY = "test-key";
process.env.ERPNEXT_API_SECRET = "test-secret";
process.env.JWT_SECRET = "test-secret";
process.env.ERPNEXT_SITE = "site1.local";

const server = await import("./server.js");
const {
  validateErpnextFrontendUrl,
  isPublicImagePath,
  encodeImagePath,
  erp,
  handleImageProxy,
  streamWebToResponse
} = server;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockRes() {
  let body = null;
  return {
    statusCode: 200,
    headers: {},
    ended: false,
    status(code) { this.statusCode = code; return this; },
    json(data) { body = data; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    write(chunk) { body = (body === null ? chunk : Buffer.concat([body, chunk])); return true; },
    end() { this.ended = true; },
    get body() { return body; },
    get writableEnded() { return this.ended; },
    get headersSent() { return false; },
    aborted: false
  };
}

function mockJsonResponse(data, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    async json() { return data; },
    body: null
  };
}

function mockStreamResponse(chunks, status = 200, contentType = "image/jpeg", extraHeaders = {}) {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    }
  });
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ "content-type": contentType, ...extraHeaders }),
    async json() { throw new Error("not json"); },
    body: stream
  };
}

function createMockFetch(itemResponse, imageResponse) {
  return async (url, options) => {
    const urlStr = String(url);
    if (urlStr.includes("/api/resource/Item/")) {
      return itemResponse;
    }
    return imageResponse;
  };
}

const originalFetch = globalThis.fetch;

async function withMockFetch(mockFetch, fn) {
  globalThis.fetch = mockFetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function runValidationChild(overrides = {}) {
  const env = {
    ...process.env,
    ERPNEXT_FRONTEND_URL: "http://frontend:8080",
    ERPNEXT_API_KEY: "test-key",
    ERPNEXT_API_SECRET: "test-secret",
    JWT_SECRET: "test-secret",
    ...overrides
  };
  const allowlist = Object.prototype.hasOwnProperty.call(overrides, "APPROVED_IMAGE_PROXY_HOSTNAMES")
    ? overrides.APPROVED_IMAGE_PROXY_HOSTNAMES
    : "frontend";
  if (allowlist === undefined) delete env.APPROVED_IMAGE_PROXY_HOSTNAMES;
  else env.APPROVED_IMAGE_PROXY_HOSTNAMES = allowlist;

  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "import('./server.js').then(() => process.exit(0)).catch(() => process.exit(1))"
      ],
      { cwd: fileURLToPath(new URL(".", import.meta.url)), env, stdio: ["ignore", "ignore", "ignore"] }
    );
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("startup validation child timed out"));
    }, 10000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

const validItem = mockJsonResponse({ item_code: "test-item", image: "/files/test-item.jpg" });

const validImage = mockStreamResponse(
  [new TextEncoder().encode("fake-image-data")],
  200,
  "image/jpeg"
);

// ---------------------------------------------------------------------------
// URL validation tests
// ---------------------------------------------------------------------------

test("validateErpnextFrontendUrl accepts valid http URL", () => {
  assert.ok(validateErpnextFrontendUrl("http://test-host:8080"));
});

test("validateErpnextFrontendUrl accepts valid https URL", () => {
  assert.ok(validateErpnextFrontendUrl("https://test-host:443"));
});

test("validateErpnextFrontendUrl rejects disallowed scheme", () => {
  assert.ok(!validateErpnextFrontendUrl("ftp://test-host"));
});

test("validateErpnextFrontendUrl rejects disallowed hostname", () => {
  assert.ok(!validateErpnextFrontendUrl("http://evil-host:8080"));
});

test("validateErpnextFrontendUrl rejects embedded credentials", () => {
  assert.ok(!validateErpnextFrontendUrl("http://user:pass@test-host:8080"));
});

test("validateErpnextFrontendUrl rejects a port that is not allowed", () => {
  assert.ok(!validateErpnextFrontendUrl("http://test-host:8081"));
});

test("validateErpnextFrontendUrl accepts the Frappe frontend port of the project", () => {
  // The Frappe stack publishes its frontend on port 8081 when it runs on its
  // own machine, so that port has to be usable for the split deployment.
  assert.ok(
    validateErpnextFrontendUrl("http://test-host:8081", {
      APPROVED_IMAGE_PROXY_HOSTNAMES: "test-host",
      APPROVED_IMAGE_PROXY_PORTS: "80,443,8080,8081"
    })
  );
});

test("validateErpnextFrontendUrl rejects query string", () => {
  assert.ok(!validateErpnextFrontendUrl("http://test-host:8080/?x=1"));
});

test("validateErpnextFrontendUrl rejects fragment", () => {
  assert.ok(!validateErpnextFrontendUrl("http://test-host:8080/#x"));
});

test("validateErpnextFrontendUrl rejects unexpected path", () => {
  assert.ok(!validateErpnextFrontendUrl("http://test-host:8080/some/path"));
});

test("validateErpnextFrontendUrl rejects malformed URL", () => {
  assert.ok(!validateErpnextFrontendUrl("not-a-url"));
});

test("validateErpnextFrontendUrl rejects empty string", () => {
  assert.ok(!validateErpnextFrontendUrl(""));
});

test("server startup fails when image hostname allowlist is missing", async () => {
  const result = await runValidationChild({ APPROVED_IMAGE_PROXY_HOSTNAMES: undefined });
  assert.notStrictEqual(result.code, 0);
});

test("server startup fails when image hostname does not match URL", async () => {
  const result = await runValidationChild({ APPROVED_IMAGE_PROXY_HOSTNAMES: "test-erpnext-frontend" });
  assert.notStrictEqual(result.code, 0);
});

test("server startup validation passes for matching image hostname", async () => {
  const result = await runValidationChild();
  assert.strictEqual(result.code, 0);
});

// ---------------------------------------------------------------------------
// Image path validation tests
// ---------------------------------------------------------------------------

test("isPublicImagePath accepts valid public path", () => {
  assert.ok(isPublicImagePath("/files/Chicken Rice.jpg"));
});

test("isPublicImagePath rejects traversal", () => {
  assert.ok(!isPublicImagePath("/files/../../etc/passwd"));
});

test("isPublicImagePath rejects absolute URL", () => {
  assert.ok(!isPublicImagePath("http://evil.com/image.jpg"));
});

test("isPublicImagePath rejects protocol-relative URL", () => {
  assert.ok(!isPublicImagePath("//evil.com/image.jpg"));
});

test("isPublicImagePath rejects private files path", () => {
  assert.ok(!isPublicImagePath("/private/files/secret.jpg"));
});

test("isPublicImagePath rejects non-files path", () => {
  assert.ok(!isPublicImagePath("/assets/image.jpg"));
});

test("isPublicImagePath rejects empty string", () => {
  assert.ok(!isPublicImagePath(""));
});

test("isPublicImagePath rejects null", () => {
  assert.ok(!isPublicImagePath(null));
});

test("isPublicImagePath rejects encoded traversal %2e%2e", () => {
  assert.ok(!isPublicImagePath("/files/%2e%2e/etc/passwd"));
});

test("isPublicImagePath rejects encoded traversal %2E%2E", () => {
  assert.ok(!isPublicImagePath("/files/%2E%2E/etc/passwd"));
});

test("isPublicImagePath rejects backslashes", () => {
  assert.ok(!isPublicImagePath("/files/..\\..\\etc/passwd"));
});

test("isPublicImagePath rejects mixed encoded traversal", () => {
  assert.ok(!isPublicImagePath("/files/%2e%2E/etc/passwd"));
});

test("isPublicImagePath rejects double-encoded traversal %252e%252e", () => {
  assert.ok(!isPublicImagePath("/files/%252e%252e/etc/passwd"));
});

test("isPublicImagePath rejects triple-encoded traversal", () => {
  assert.ok(!isPublicImagePath("/files/%25252e%25252e/etc/passwd"));
});

test("isPublicImagePath rejects malformed percent-encoding %2", () => {
  assert.ok(!isPublicImagePath("/files/%2/etc/passwd"));
});

test("isPublicImagePath rejects malformed percent-encoding %ZZ", () => {
  assert.ok(!isPublicImagePath("/files/%ZZ/etc/passwd"));
});

test("isPublicImagePath accepts percent-encoded spaces", () => {
  assert.ok(isPublicImagePath("/files/My%20Item.jpg"));
});

test("isPublicImagePath accepts percent-encoded special chars", () => {
  assert.ok(isPublicImagePath("/files/a%3Fb%23c%26d%3De.jpg"));
});

// ---------------------------------------------------------------------------
// Encoding tests
// ---------------------------------------------------------------------------

test("encodeImagePath percent-encodes spaces", () => {
  assert.strictEqual(encodeImagePath("/files/My Item.jpg"), "/files/My%20Item.jpg");
});

test("encodeImagePath preserves slashes", () => {
  assert.strictEqual(encodeImagePath("/files/a/b.jpg"), "/files/a/b.jpg");
});

test("encodeImagePath encodes question mark", () => {
  assert.strictEqual(encodeImagePath("/files/a?b.jpg"), "/files/a%3Fb.jpg");
});

test("encodeImagePath encodes hash", () => {
  assert.strictEqual(encodeImagePath("/files/a#b.jpg"), "/files/a%23b.jpg");
});

test("encodeImagePath encodes ampersand", () => {
  assert.strictEqual(encodeImagePath("/files/a&b.jpg"), "/files/a%26b.jpg");
});

test("encodeImagePath encodes equals", () => {
  assert.strictEqual(encodeImagePath("/files/a=b.jpg"), "/files/a%3Db.jpg");
});

test("encodeImagePath rejects traversal", () => {
  assert.throws(() => encodeImagePath("/files/../../etc/passwd"), /Invalid path/);
});

test("encodeImagePath rejects double-encoded traversal", () => {
  assert.throws(() => encodeImagePath("/files/%252e%252e/etc/passwd"), /Invalid path/);
});

test("encodeImagePath rejects malformed encoding", () => {
  assert.throws(() => encodeImagePath("/files/%2/etc/passwd"), /Invalid path/);
});

test("encodeImagePath encodes spaces", () => {
  assert.strictEqual(encodeImagePath("/files/My Item.jpg"), "/files/My%20Item.jpg");
});

// ---------------------------------------------------------------------------
// ERPNext transport tests (fetchFn dependency injection)
// ---------------------------------------------------------------------------

test("erp returns parsed JSON on success", async () => {
  const mockFetch = async () => mockJsonResponse({ data: [{ item_code: "x" }] });
  const result = await erp("/api/resource/Item/x", {}, mockFetch);
  // erp() extracts the .data field from ERPNext list responses
  assert.deepStrictEqual(result, [{ item_code: "x" }]);
});

test("erp handles non-ok response", async () => {
  const mockFetch = async () => mockJsonResponse({ error: "not found" }, 404);
  await assert.rejects(
    () => erp("/api/resource/Item/x", {}, mockFetch),
    (err) => err.status === 404
  );
});

// ---------------------------------------------------------------------------
// Route handler tests (redirect rejection)
// ---------------------------------------------------------------------------

test("handleImageProxy rejects 301 redirect", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = {
    status: 301,
    headers: new Headers({ location: "http://evil.com/redirect" }),
    ok: false,
    async json() { throw new Error("not json"); },
    body: null
  };
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 502);
  });
});

test("handleImageProxy rejects 302 redirect", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = {
    status: 302,
    headers: new Headers({ location: "/" }),
    ok: false,
    async json() { throw new Error("not json"); },
    body: null
  };
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 502);
  });
});

test("handleImageProxy rejects 307 redirect", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = {
    status: 307,
    headers: new Headers({ location: "http://internal/service" }),
    ok: false,
    async json() { throw new Error("not json"); },
    body: null
  };
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 502);
  });
});

test("handleImageProxy rejects 308 redirect", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = {
    status: 308,
    headers: new Headers({ location: "http://internal/service" }),
    ok: false,
    async json() { throw new Error("not json"); },
    body: null
  };
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 502);
  });
});

// ---------------------------------------------------------------------------
// MIME type validation tests
// ---------------------------------------------------------------------------

test("handleImageProxy rejects HTML content type", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = mockStreamResponse(
    [new TextEncoder().encode("<html>")],
    200,
    "text/html"
  );
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 502);
  });
});

test("handleImageProxy rejects JSON content type", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = mockStreamResponse(
    [new TextEncoder().encode('{"key":"value"}')],
    200,
    "application/json"
  );
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 502);
  });
});

test("handleImageProxy serves valid JPEG", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = mockStreamResponse(
    [new TextEncoder().encode("fake-jpeg-data")],
    200,
    "image/jpeg"
  );
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.headers["Content-Type"], "image/jpeg");
  });
});

test("handleImageProxy fetches only the allowlisted frontend origin under /files/", async () => {
  let imageUrl = null;
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/My Item.jpg" });
  const imageResp = mockStreamResponse(
    [new TextEncoder().encode("fake-image-data")],
    200,
    "image/jpeg"
  );
  const captureFetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes("/api/resource/Item/")) return itemResp;
    imageUrl = urlStr;
    return imageResp;
  };
  await withMockFetch(captureFetch, async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 200);
  });
  assert.ok(imageUrl, "image fetch should be called");
  const parsed = new URL(imageUrl);
  assert.strictEqual(parsed.origin, "http://test-host:8080");
  assert.strictEqual(parsed.pathname, "/files/My%20Item.jpg");
  assert.ok(!parsed.pathname.includes(".."));
});

test("handleImageProxy does not fetch image when item image is traversal", async () => {
  let imageFetched = false;
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/%252e%252e/etc/passwd" });
  const imageResp = mockStreamResponse(
    [new TextEncoder().encode("fake-image-data")],
    200,
    "image/jpeg"
  );
  const captureFetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes("/api/resource/Item/")) return itemResp;
    imageFetched = true;
    return imageResp;
  };
  await withMockFetch(captureFetch, async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 404);
  });
  assert.strictEqual(imageFetched, false);
});

// ---------------------------------------------------------------------------
// Stream lifecycle tests (streamWebToResponse directly)
// ---------------------------------------------------------------------------

test("streamWebToResponse completes normally", async () => {
  const chunks = [new TextEncoder().encode("hello "), new TextEncoder().encode("world")];
  const body = {
    getReader: () => {
      let i = 0;
      return {
        read: async () => {
          if (i < chunks.length) {
            return { done: false, value: chunks[i++] };
          }
          return { done: true, value: undefined };
        },
        releaseLock() { /* no-op */ }
      };
    }
  };
  const res = mockRes();
  await streamWebToResponse(body, res);
  assert.strictEqual(Buffer.from(res.body).toString(), "hello world");
});

test("streamWebToResponse rejects on aborted signal", async () => {
  const controller = new AbortController();
  controller.abort();
  const body = {
    getReader: () => ({
      read: async () => ({ done: false, value: new Uint8Array([1]) }),
      releaseLock() { /* no-op */ }
    })
  };
  const res = mockRes();
  await assert.rejects(
    streamWebToResponse(body, res, { signal: controller.signal }),
    /aborted/
  );
});

test("streamWebToResponse enforces maxBytes", async () => {
  const chunks = [
    new TextEncoder().encode("AAAA"),
    new TextEncoder().encode("BBBB"),
    new TextEncoder().encode("CCCC"),
    new TextEncoder().encode("DDDD")
  ];
  const body = {
    getReader: () => {
      let i = 0;
      return {
        read: async () => {
          if (i < chunks.length) {
            return { done: false, value: chunks[i++] };
          }
          return { done: true, value: undefined };
        },
        releaseLock() { /* no-op */ }
      };
    }
  };
  const res = mockRes();
  // maxBytes = 8 bytes; chunks total 16 bytes → should reject at 3rd chunk (12 bytes > 8)
  await assert.rejects(
    streamWebToResponse(body, res, { maxBytes: 8 }),
    /response too large/
  );
});

test("streamWebToResponse handles stream error", async () => {
  const body = {
    getReader: () => ({
      read: async () => {
        throw new Error("stream read failed");
      },
      releaseLock() { /* no-op */ },
      cancel() { /* no-op */ }
    })
  };
  const res = mockRes();
  await assert.rejects(server.streamWebToResponse(body, res), /stream read failed/);
});

test("streamWebToResponse cancels upstream reader on stream error", async () => {
  let cancelCalled = false;
  const body = {
    getReader: () => ({
      read: async () => {
        throw new Error("stream read failed");
      },
      releaseLock() { /* no-op */ },
      cancel() { cancelCalled = true; }
    })
  };
  const res = mockRes();
  await assert.rejects(server.streamWebToResponse(body, res), /stream read failed/);
  assert.strictEqual(cancelCalled, true, "reader.cancel() should be called on stream error");
});

test("streamWebToResponse cancels upstream reader on maxBytes exceeded", async () => {
  const chunks = [
    new TextEncoder().encode("AAAA"),
    new TextEncoder().encode("BBBB"),
    new TextEncoder().encode("CCCC")
  ];
  let cancelCalled = false;
  const body = {
    getReader: () => {
      let i = 0;
      return {
        read: async () => {
          if (i < chunks.length) {
            return { done: false, value: chunks[i++] };
          }
          return { done: true, value: undefined };
        },
        releaseLock() { /* no-op */ },
        cancel() { cancelCalled = true; }
      };
    }
  };
  const res = mockRes();
  await assert.rejects(
    streamWebToResponse(body, res, { maxBytes: 8 }),
    /response too large/
  );
  assert.strictEqual(cancelCalled, true, "reader.cancel() should be called when maxBytes exceeded");
});

test("streamWebToResponse cancels upstream reader on signal abort", async () => {
  const controller = new AbortController();
  let readStarted;
  const readStartedPromise = new Promise((resolve) => {
    readStarted = resolve;
  });
  let resolveRead;
  const pendingRead = new Promise((resolve) => {
    resolveRead = resolve;
  });
  let cancelCalled = false;
  const body = {
    getReader: () => {
      return {
        read: async () => {
          readStarted();
          return pendingRead;
        },
        releaseLock() { /* no-op */ },
        cancel() { cancelCalled = true; }
      };
    }
  };
  const res = mockRes();
  const streamPromise = streamWebToResponse(body, res, { signal: controller.signal });
  await readStartedPromise;
  controller.abort();
  resolveRead({ done: false, value: new Uint8Array([1]) });
  await assert.rejects(streamPromise, /aborted/);
  assert.strictEqual(cancelCalled, true, "reader.cancel() should be called on signal abort");
  assert.strictEqual(res.writableEnded, true, "response should end on signal abort");
});

test("streamWebToResponse cleans backpressure listeners on signal abort", async () => {
  const controller = new AbortController();
  let writeStarted;
  const writeStartedPromise = new Promise((resolve) => {
    writeStarted = resolve;
  });
  let cancelCalled = false;
  let readCount = 0;
  const body = {
    getReader: () => ({
      read: async () => {
        readCount++;
        return { done: false, value: new Uint8Array([1]) };
      },
      releaseLock() { /* no-op */ },
      cancel() { cancelCalled = true; }
    })
  };
  const res = new EventEmitter();
  res.ended = false;
  res.write = () => {
    writeStarted();
    return false;
  };
  res.end = () => { res.ended = true; };
  Object.defineProperty(res, "writableEnded", { get: () => res.ended });

  const streamPromise = streamWebToResponse(body, res, { signal: controller.signal });
  await writeStartedPromise;
  assert.strictEqual(readCount, 1);
  assert.strictEqual(res.listenerCount("drain"), 1);
  assert.strictEqual(res.listenerCount("close"), 1);
  assert.strictEqual(res.listenerCount("error"), 1);

  controller.abort();
  await assert.rejects(streamPromise, /aborted/);
  assert.strictEqual(cancelCalled, true, "reader.cancel() should be called on signal abort");
  assert.strictEqual(res.writableEnded, true, "response should end on signal abort");
  assert.strictEqual(res.listenerCount("drain"), 0);
  assert.strictEqual(res.listenerCount("close"), 0);
  assert.strictEqual(res.listenerCount("error"), 0);
});

test("streamWebToResponse does not cancel upstream reader on normal completion", async () => {
  let cancelCalled = false;
  const chunks = [new TextEncoder().encode("hello ")];
  const body = {
    getReader: () => {
      let i = 0;
      return {
        read: async () => {
          if (i < chunks.length) {
            return { done: false, value: chunks[i++] };
          }
          return { done: true, value: undefined };
        },
        releaseLock() { /* no-op */ },
        cancel() { cancelCalled = true; }
      };
    }
  };
  const res = mockRes();
  await streamWebToResponse(body, res);
  assert.strictEqual(cancelCalled, false, "reader.cancel() should NOT be called on normal completion");
  assert.strictEqual(Buffer.from(res.body).toString(), "hello ");
});

test("streamWebToResponse stops on client disconnect mid-stream", async () => {
  const chunks = [
    new TextEncoder().encode("chunk1"),
    new TextEncoder().encode("chunk2"),
    new TextEncoder().encode("chunk3")
  ];
  const body = {
    getReader: () => {
      let i = 0;
      return {
        read: async () => {
          if (i < chunks.length) {
            return { done: false, value: chunks[i++] };
          }
          return { done: true, value: undefined };
        },
        releaseLock() { /* no-op */ }
      };
    }
  };
  const res = mockRes();
  let writeCount = 0;
  const originalWrite = res.write.bind(res);
  res.write = (chunk) => {
    writeCount++;
    originalWrite(chunk);
    if (writeCount >= 1) {
      res.ended = true;
    }
    return true;
  };

  await streamWebToResponse(body, res);
  assert.strictEqual(Buffer.from(res.body).toString(), "chunk1");
});

test("streamWebToResponse aborts stalled body via signal", async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 30);

  const body = {
    getReader: () => ({
      read: async () => {
        return new Promise(() => {});
      },
      releaseLock() { /* no-op */ }
    })
  };
  const res = mockRes();

  await assert.rejects(
    streamWebToResponse(body, res, { signal: controller.signal }),
    /aborted/
  );
});

// ---------------------------------------------------------------------------
// Route handler: invalid item code
// ---------------------------------------------------------------------------

test("handleImageProxy rejects invalid item code", async () => {
  await withMockFetch(createMockFetch(validItem, validImage), async () => {
    const req = { params: { item_code: "../../etc/passwd" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 400);
  });
});

test("handleImageProxy accepts uppercase ERPNext item codes", async () => {
  await withMockFetch(createMockFetch(validItem, validImage), async () => {
    const req = { params: { item_code: "M5-SYNTHETIC-NON-STOCK" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 200);
  });
});

// ---------------------------------------------------------------------------
// Route handler: item not found / no image
// ---------------------------------------------------------------------------

test("handleImageProxy returns 404 when item has no image", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: null });
  await withMockFetch(createMockFetch(itemResp, validImage), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 404);
  });
});

test("handleImageProxy returns 404 when ERPNext item is absent", async () => {
  const missingFetch = async () => mockJsonResponse({ error: "missing" }, 404);
  await withMockFetch(missingFetch, async () => {
    const req = { params: { item_code: "missing-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 404);
    assert.deepStrictEqual(res.body, {
      error: { code: "NOT_FOUND", message: "Menu item was not found." }
    });
  });
});

// ---------------------------------------------------------------------------
// Route handler: ERPNext fetch error → 502
// ---------------------------------------------------------------------------

test("handleImageProxy returns 502 when ERPNext fetch fails", async () => {
  const failingFetch = async () => { throw new Error("network down"); };
  await withMockFetch(failingFetch, async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 502);
  });
});

test("streamWebToResponse removes abort listener on normal completion", async () => {
  const controller = new AbortController();
  const chunks = [new TextEncoder().encode("chunk1"), new TextEncoder().encode("chunk2")];
  const body = {
    getReader: () => {
      let i = 0;
      return {
        read: async () => {
          if (i < chunks.length) {
            return { done: false, value: chunks[i++] };
          }
          return { done: true, value: undefined };
        },
        releaseLock() { /* no-op */ }
      };
    }
  };
  const res = mockRes();
  // Override writableEnded to always return false so res.end() is called on completion
  Object.defineProperty(res, "writableEnded", { get: () => false });
  let endCount = 0;
  const originalEnd = res.end.bind(res);
  res.end = () => { endCount++; originalEnd(); };

  await streamWebToResponse(body, res, { signal: controller.signal });
  assert.strictEqual(endCount, 1); // streamWebToResponse called res.end() once

  // Abort after completion — listener should have been removed, so res.end() not called again
  controller.abort();
  assert.strictEqual(endCount, 1); // res.end() NOT called again
});

test("streamWebToResponse removes abort listener on stream error", async () => {
  const controller = new AbortController();
  const body = {
    getReader: () => ({
      read: async () => {
        throw new Error("stream read failed");
      },
      releaseLock() { /* no-op */ }
    })
  };
  const res = mockRes();
  Object.defineProperty(res, "writableEnded", { get: () => false });
  let endCount = 0;
  const originalEnd = res.end.bind(res);
  res.end = () => { endCount++; originalEnd(); };

  await assert.rejects(server.streamWebToResponse(body, res, { signal: controller.signal }), /stream read failed/);
  assert.strictEqual(endCount, 1); // res.end() called once by streamWebToResponse

  // Abort after error — listener should have been removed
  controller.abort();
  assert.strictEqual(endCount, 1); // res.end() NOT called again
});

test("streamWebToResponse removes abort listener on maxBytes exceeded", async () => {
  const controller = new AbortController();
  const chunks = [
    new TextEncoder().encode("AAAA"),
    new TextEncoder().encode("BBBB"),
    new TextEncoder().encode("CCCC"),
    new TextEncoder().encode("DDDD")
  ];
  const body = {
    getReader: () => {
      let i = 0;
      return {
        read: async () => {
          if (i < chunks.length) {
            return { done: false, value: chunks[i++] };
          }
          return { done: true, value: undefined };
        },
        releaseLock() { /* no-op */ }
      };
    }
  };
  const res = mockRes();
  Object.defineProperty(res, "writableEnded", { get: () => false });
  let endCount = 0;
  const originalEnd = res.end.bind(res);
  res.end = () => { endCount++; originalEnd(); };

  await assert.rejects(
    streamWebToResponse(body, res, { signal: controller.signal, maxBytes: 8 }),
    /response too large/
  );
  assert.strictEqual(endCount, 1); // res.end() called once by maxBytes rejection

  // Abort after maxBytes rejection — listener should have been removed
  controller.abort();
  assert.strictEqual(endCount, 1); // res.end() NOT called again
});

test("handleImageProxy rejects oversized Content-Length before sending headers", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = {
    status: 200,
    headers: new Headers({ "content-type": "image/jpeg", "content-length": "20000000" }), // 20 MB > 10 MiB
    ok: true,
    async json() { throw new Error("not json"); },
    body: null
  };
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 502);
    assert.strictEqual(res.body.error.message, "Image response too large.");
    assert.strictEqual(res.body.error.code, "MENU_IMAGE_TOO_LARGE");
    assert.strictEqual(res.headers["content-type"], undefined);
  });
});

test("handleImageProxy allows Content-Length within limit", async () => {
  const itemResp = mockJsonResponse({ item_code: "x", image: "/files/x.jpg" });
  const imageResp = mockStreamResponse(
    [new TextEncoder().encode("fake-jpeg-data")],
    200,
    "image/jpeg",
    { "content-length": "100" } // 100 bytes < 10 MiB
  );
  await withMockFetch(createMockFetch(itemResp, imageResp), async () => {
    const req = { params: { item_code: "test-item" } };
    const res = mockRes();
    await handleImageProxy(req, res);
    assert.strictEqual(res.statusCode, 200);
  });
});

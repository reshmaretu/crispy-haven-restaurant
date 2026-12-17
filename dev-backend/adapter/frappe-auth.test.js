import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { test } from "node:test";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  MAX_SESSION_LIFETIME_SECONDS,
  auth,
  issueToken,
  mapAdapterRole,
  ROLE_MAP,
  roles
} from "./auth.js";
import { login, logout, refresh, extractFrappeSid } from "./routes/auth.js";
import {
  configureFrappeSessionStore,
  getFrappeSession
} from "./frappe-session-store.js";
import { configureRequestLimitRedis } from "./request-limits.js";

class FakeRedis {
  values = new Map();

  async set(key, value) {
    this.values.set(key, value);
  }

  async get(key) {
    return this.values.get(key) || null;
  }

  async expire(key) {
    return this.values.has(key) ? 1 : 0;
  }

  async del(key) {
    return this.values.delete(key) ? 1 : 0;
  }

  async eval() {
    return [1, 0];
  }
}

configureRequestLimitRedis(new FakeRedis());

function response(status, data = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Unauthorized",
    json: async () => data
  };
}

function mockResponse() {
  return {
    statusCode: 200,
    headers: {},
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

test("extracts only an authenticated sid cookie from Frappe response headers", () => {
  assert.equal(extractFrappeSid({
    getSetCookie: () => ["sid=abc123; Path=/; HttpOnly", "user_id=staff@example.com; Path=/"]
  }), "sid=abc123");
  assert.equal(extractFrappeSid({
    getSetCookie: () => ["sid=Guest; Path=/"]
  }), null);
});

test("platform and legacy administrator roles are not promoted to Application Admin", () => {
  assert.equal(ROLE_MAP["System Manager"], undefined);
  assert.equal(ROLE_MAP["Restaurant Admin / Manager"], undefined);
  assert.equal(ROLE_MAP["Cashier Manager"], undefined);
  assert.equal(ROLE_MAP["Kitchen Lead"], undefined);
  assert.equal(mapAdapterRole(["System Manager"]), null);
  assert.equal(mapAdapterRole(["Restaurant Admin / Manager"]), null);
  assert.equal(mapAdapterRole(["Cashier Manager"]), null);
  assert.equal(mapAdapterRole(["Kitchen Lead"]), null);
  assert.equal(mapAdapterRole(["Administrator"]), null);
});

test("role mapping accepts one active capability and rejects conflicts or unknown roles", () => {
  assert.equal(mapAdapterRole(["All", "Cashier"]), "cashier");
  assert.equal(mapAdapterRole(["Cashier", "All", "Guest"]), "cashier");
  assert.equal(mapAdapterRole(["Kitchen Staff", "All", "Guest"]), "kitchen_staff");
  assert.equal(mapAdapterRole(["Guest"]), null);
  assert.equal(mapAdapterRole(["Cashier User", "Cashier"]), "cashier");
  assert.equal(mapAdapterRole(["Cashier", "Kitchen Staff"]), null);
  assert.equal(mapAdapterRole(["Cashier", "Unknown Application Role"]), null);
  assert.equal(mapAdapterRole(["Cashier", "Guest", "Unknown Application Role"]), null);
  assert.equal(mapAdapterRole(null), null);
  assert.deepEqual(roles.staff, ["cashier", "kitchen_staff"]);
});

test("login stores Frappe sid server-side and returns only an opaque Adapter token", async () => {
  const redis = new FakeRedis();
  configureFrappeSessionStore(redis);
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith("/api/method/login")) {
      return {
        ...response(200),
        headers: { getSetCookie: () => ["sid=frappe-secret; Path=/; HttpOnly"] }
      };
    }
    if (url.includes("/api/method/crispy_haven.api.get_adapter_roles")) {
      return response(200, { message: ["Kitchen Staff"] });
    }
    return response(200, {
      data: {
        name: "staff@example.com",
        full_name: "Kitchen Staff",
        roles: []
      }
    });
  };

  try {
    const res = mockResponse();
    await login({ body: { username: "staff@example.com", password: "not-returned" } }, res);

    assert.equal(res.statusCode, 200);
    assert.ok(res.body.token);
    assert.equal(JSON.stringify(res.body).includes("frappe-secret"), false);
    const payload = jwt.decode(res.body.token);
    assert.equal(payload.username, "staff@example.com");
    assert.equal(payload.sub, "staff@example.com");
    assert.equal(payload.aud, "crispy-haven-adapter");
    assert.ok(payload.exp - payload.iat <= ACCESS_TOKEN_TTL_SECONDS);
    assert.equal(typeof payload.jti, "string");
    assert.equal(jwt.decode(res.body.token, { complete: true }).header.kid, "crispy-haven-local");
    assert.equal(typeof payload.sessionId, "string");
    assert.equal(await getFrappeSession(payload.sessionId), "sid=frappe-secret");
    assert.equal(requests[0].options.body.includes("not-returned"), true);
    assert.match(requests[1].url, /api\/resource\/User\/staff%40example\.com$/);
    assert.equal(requests[1].options.headers.Cookie, "sid=frappe-secret");
    assert.equal(requests[1].options.headers.Authorization, undefined);
    assert.match(requests[2].url, /api\/method\/crispy_haven\.api\.get_adapter_roles$/);
    assert.equal(requests[2].options.headers.Cookie, "sid=frappe-secret");
    assert.equal(requests[2].options.headers.Authorization, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("login is limited by account and source IP without permanent lockout", async () => {
  const redis = new FakeRedis();
  redis.eval = async () => [0, 2500];
  configureRequestLimitRedis(redis);
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error("blocked login must not call Frappe");
  };

  try {
    const res = mockResponse();
    await login(
      { ip: "192.0.2.10", body: { username: "staff@example.com", password: "wrong" } },
      res
    );

    assert.equal(res.statusCode, 429);
    assert.equal(res.headers["Retry-After"], "3");
    assert.equal(res.body.error.code, "RATE_LIMITED");
    assert.equal(fetchCount, 0);
  } finally {
    configureRequestLimitRedis(new FakeRedis());
    globalThis.fetch = originalFetch;
  }
});

test("login revokes the Frappe session when the user has no Adapter role", async () => {
  const redis = new FakeRedis();
  configureFrappeSessionStore(redis);
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith("/api/method/login")) {
      return {
        ...response(200),
        headers: { getSetCookie: () => ["sid=unmapped-user; Path=/; HttpOnly"] }
      };
    }
    if (url.includes("/api/method/crispy_haven.api.get_adapter_roles")) {
      return response(200, { message: [] });
    }
    return response(200, { data: { name: "unmapped@example.com", roles: [] } });
  };

  try {
    const res = mockResponse();
    await login({ body: { username: "unmapped@example.com", password: "unused" } }, res);

    assert.equal(res.statusCode, 401);
    assert.equal(res.body.token, undefined);
    assert.match(requests[3].url, /api\/method\/logout$/);
    assert.equal(requests[3].options.headers.Cookie, "sid=unmapped-user");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("authenticated Adapter requests receive the server-side Frappe session; missing sessions fail closed", async () => {
  const redis = new FakeRedis();
  configureFrappeSessionStore(redis);
  const sessionId = "opaque-session";
  const sessionCreatedAt = Date.now();
  await redis.set(
    `ch:frappe-session:${sessionId}`,
    JSON.stringify({ cookie: "sid=frappe-secret", createdAt: sessionCreatedAt })
  );
  const token = issueToken({
    name: "Kitchen Staff",
    username: "staff@example.com",
    role: "kitchen_staff",
    sessionId,
    sessionCreatedAt
  });
  const req = {
    body: { actor_user: "Administrator" },
    get: () => `Bearer ${token}`
  };
  const res = mockResponse();
  let called = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response(200, { message: ["Kitchen Staff"] });
  try {
    await auth(["kitchen_staff"])(req, res, () => {
      called = true;
    });

    assert.equal(called, true);
    assert.equal(req.user.frappeSessionCookie, "sid=frappe-secret");
    assert.equal(req.body.actor_user, "Administrator");
    assert.equal(jwt.decode(token).frappeSessionCookie, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }

  configureFrappeSessionStore(new FakeRedis());
  const missingRes = mockResponse();
  let missingNextCalled = false;
  await auth(["kitchen_staff"])(
    { get: () => `Bearer ${token}` },
    missingRes,
    () => {
      missingNextCalled = true;
    }
  );
  assert.equal(missingNextCalled, false);
  assert.equal(missingRes.statusCode, 401);
});

test("authentication fails closed when the Frappe session store is unavailable", async () => {
  const redis = new FakeRedis();
  redis.get = async () => {
    throw new Error("session store unavailable");
  };
  configureFrappeSessionStore(redis);
  const token = issueToken({
    name: "Kitchen Staff",
    username: "staff@example.com",
    role: "kitchen_staff",
    sessionId: "unavailable-store-session",
    sessionCreatedAt: Date.now()
  });
  const res = mockResponse();
  let nextCalled = false;

  await auth(["kitchen_staff"])(
    { get: () => `Bearer ${token}` },
    res,
    () => {
      nextCalled = true;
    }
  );

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body.error, {
    code: "DEPENDENCY_UNAVAILABLE",
    message: "Authentication is temporarily unavailable."
  });
});

test("refresh revalidates the per-user Frappe session and current role", async () => {
  const redis = new FakeRedis();
  configureFrappeSessionStore(redis);
  const sessionId = "refresh-session";
  const sessionCreatedAt = Date.now();
  await redis.set(
    `ch:frappe-session:${sessionId}`,
    JSON.stringify({ cookie: "sid=frappe-secret", createdAt: sessionCreatedAt })
  );
  const token = issueToken({
    name: "Kitchen Staff",
    username: "staff@example.com",
    role: "kitchen_staff",
    sessionId,
    sessionCreatedAt
  });
  const req = { get: () => `Bearer ${token}` };
  const authRes = mockResponse();
  let authenticated = false;
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return response(200, { message: ["Kitchen Staff"] });
  };
  try {
    await auth(["kitchen_staff"])(req, authRes, () => {
      authenticated = true;
    });
    assert.equal(authenticated, true);

    const res = mockResponse();
    await refresh(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.user.username, "staff@example.com");
    assert.equal(res.body.user.role, "kitchen_staff");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.headers.Cookie, "sid=frappe-secret");
    assert.equal(requests[0].options.headers.Authorization, undefined);
    const refreshed = jwt.decode(res.body.token);
    assert.equal(refreshed.sessionId, sessionId);
    assert.equal(refreshed.role, "kitchen_staff");
    assert.equal(refreshed.sessionStartedAt, Math.floor(sessionCreatedAt / 1000));
    assert.equal(refreshed.frappeSessionCookie, undefined);
    assert.equal(JSON.stringify(res.body).includes("frappe-secret"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a changed Frappe role immediately revokes the Adapter session", async () => {
  const redis = new FakeRedis();
  configureFrappeSessionStore(redis);
  const sessionId = "role-change-session";
  const sessionCreatedAt = Date.now();
  await redis.set(
    `ch:frappe-session:${sessionId}`,
    JSON.stringify({ cookie: "sid=frappe-secret", createdAt: sessionCreatedAt })
  );
  const token = issueToken({
    name: "Kitchen Staff",
    username: "staff@example.com",
    role: "kitchen_staff",
    sessionId,
    sessionCreatedAt
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response(200, { message: ["Cashier"] });

  try {
    const res = mockResponse();
    let nextCalled = false;
    await auth(["kitchen_staff"])(
      { get: () => `Bearer ${token}` },
      res,
      () => {
        nextCalled = true;
      }
    );

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(await redis.get(`ch:frappe-session:${sessionId}`), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("authenticated APIs enforce the subject token bucket", async () => {
  const sessionId = "rate-limited-session";
  const sessionCreatedAt = Date.now();
  const redis = new FakeRedis();
  configureFrappeSessionStore(redis);
  await redis.set(
    `ch:frappe-session:${sessionId}`,
    JSON.stringify({ cookie: "sid=frappe-secret", createdAt: sessionCreatedAt })
  );
  configureRequestLimitRedis({
    async eval() {
      return [0, 1500];
    }
  });
  const token = issueToken({
    name: "Kitchen Staff",
    username: "staff@example.com",
    role: "kitchen_staff",
    sessionId,
    sessionCreatedAt
  });
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return response(200, { message: ["Kitchen Staff"] });
  };

  try {
    const res = mockResponse();
    await auth(["kitchen_staff"])(
      { get: () => `Bearer ${token}` },
      res,
      () => assert.fail("rate-limited request must not continue")
    );
    assert.equal(res.statusCode, 429);
    assert.equal(res.headers["Retry-After"], "2");
    assert.equal(res.body.error.code, "RATE_LIMITED");
    assert.equal(fetchCount, 0);
  } finally {
    configureRequestLimitRedis(new FakeRedis());
    globalThis.fetch = originalFetch;
  }
});

test("access tokens cannot outlive the 12-hour absolute session limit", () => {
  assert.equal(ACCESS_TOKEN_TTL_SECONDS, 15 * 60);
  assert.throws(
    () => issueToken({
      name: "Kitchen Staff",
      username: "staff@example.com",
      role: "kitchen_staff",
      sessionId: "expired-session",
      sessionCreatedAt: Date.now() - (MAX_SESSION_LIFETIME_SECONDS + 1) * 1000
    }),
    /session has expired/
  );
});

test("logout deletes the Adapter session and sends the per-user cookie to Frappe", async () => {
  const redis = new FakeRedis();
  configureFrappeSessionStore(redis);
  await redis.set("ch:frappe-session:opaque-session", "sid=frappe-secret");
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return response(200);
  };

  try {
    const res = mockResponse();
    await logout({
      user: {
        sessionId: "opaque-session",
        frappeSessionCookie: "sid=frappe-secret"
      }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(await redis.get("ch:frappe-session:opaque-session"), null);
    assert.match(request.url, /api\/method\/logout$/);
    assert.equal(request.options.headers.Cookie, "sid=frappe-secret");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

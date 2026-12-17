const baseUrl = "http://backend:8000";
const site = process.env.M5_SITE;
const cashier = {
  username: process.env.M5_CASHIER_USER,
  password: process.env.M5_CASHIER_PASSWORD
};
const kitchen = {
  username: process.env.M5_KITCHEN_USER,
  password: process.env.M5_KITCHEN_PASSWORD
};
const service = {
  username: process.env.M5_SERVICE_USER,
  apiKey: process.env.M5_ERPNEXT_API_KEY,
  apiSecret: process.env.M5_ERPNEXT_API_SECRET
};
const salesOrder = process.env.M5_SALES_ORDER;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function setCookieValue(headers) {
  const values = typeof headers.getSetCookie === "function"
    ? headers.getSetCookie()
    : [headers.get("set-cookie") || ""];
  const cookie = values
    .map((value) => value.match(/(?:^|,\s*)(sid=[^;,]+)/)?.[1])
    .find(Boolean);
  assert(cookie, "Frappe login did not return an sid cookie.");
  return cookie;
}

async function request(path, { method = "GET", cookie = null, authorization = null, body = null } = {}) {
  const headers = {
    Accept: "application/json",
    "X-Frappe-Site-Name": site
  };
  if (cookie) headers.Cookie = cookie;
  if (authorization) headers.Authorization = authorization;
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  return {
    status: response.status,
    body: await response.text()
  };
}

async function login(identity) {
  const response = await fetch(`${baseUrl}/api/method/login`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Frappe-Site-Name": site
    },
    body: JSON.stringify({ usr: identity.username, pwd: identity.password })
  });
  assert(response.ok, `Frappe login failed for ${identity.username}: ${response.status}`);
  return setCookieValue(response.headers);
}

async function probeHuman(label, identity) {
  const cookie = await login(identity);
  const observations = [];
  const cases = [
    {
      name: "self_user_read",
      path: `/api/resource/User/${encodeURIComponent(identity.username)}`,
      expected: 200
    },
    {
      name: "adapter_role_read",
      path: "/api/method/crispy_haven.api.get_adapter_roles",
      expected: 200
    },
    {
      name: "required_order_read",
      path: `/api/method/crispy_haven.api.get_order?sales_order=${encodeURIComponent(salesOrder)}`,
      expected: 200
    },
    {
      name: "generic_comment_read_denied",
      path: "/api/resource/Comment",
      expected: 403
    },
    {
      name: "generic_frappe_method_denied",
      path: "/api/method/frappe.ping",
      expected: 403
    }
  ];
  for (const item of cases) {
    const result = await request(item.path, { cookie });
    assert(
      result.status === item.expected,
      `${label} ${item.name}: expected ${item.expected}, got ${result.status}: ${result.body}`
    );
    if (item.expected === 403) {
      assert(
        result.body.includes("not authorized for the current M5 identity"),
        `${label} ${item.name}: denial did not use the request-boundary message: ${result.body}`
      );
    }
    observations.push({ name: item.name, status: result.status, expected: item.expected });
  }
  const logout = await request("/api/method/logout", { method: "POST", cookie });
  assert(logout.status === 200, `${label} logout: expected 200, got ${logout.status}: ${logout.body}`);
  observations.push({ name: "logout", status: logout.status, expected: 200 });
  return observations;
}

async function probeService() {
  const authorization = `token ${service.apiKey}:${service.apiSecret}`;
  const observations = [];
  const cases = [
    {
      name: "frappe_ping",
      path: "/api/method/frappe.ping",
      expected: 200
    },
    {
      name: "item_read",
      path: "/api/resource/Item?limit_page_length=1",
      expected: 200
    },
    {
      name: "required_order_read",
      path: `/api/method/crispy_haven.api.get_order?sales_order=${encodeURIComponent(salesOrder)}`,
      expected: 200
    },
    {
      name: "generic_comment_read_denied",
      path: "/api/resource/Comment",
      expected: 403
    },
    {
      name: "service_user_read_denied",
      path: `/api/resource/User/${encodeURIComponent(service.username)}`,
      expected: 403
    },
    {
      name: "generic_frappe_method_denied",
      path: "/api/method/frappe.get_list",
      expected: 403
    }
  ];
  for (const item of cases) {
    const result = await request(item.path, { authorization });
    assert(
      result.status === item.expected,
      `service ${item.name}: expected ${item.expected}, got ${result.status}: ${result.body}`
    );
    if (item.expected === 403) {
      assert(
        result.body.includes("not authorized for the current M5 identity"),
        `service ${item.name}: denial did not use the request-boundary message: ${result.body}`
      );
    }
    observations.push({ name: item.name, status: result.status, expected: item.expected });
  }
  return observations;
}

try {
  assert(site, "M5_SITE is required.");
  assert(cashier.username && cashier.password, "Cashier credentials are required.");
  assert(kitchen.username && kitchen.password, "Kitchen credentials are required.");
  assert(service.username && service.apiKey && service.apiSecret, "Service credentials are required.");
  assert(salesOrder, "M5_SALES_ORDER is required.");
  const evidence = {
    probe_completed: true,
    direct_frappe_http: true,
    synthetic_only: true,
    cashier: await probeHuman("cashier", cashier),
    kitchen: await probeHuman("kitchen", kitchen),
    service: await probeService()
  };
  console.log(JSON.stringify(evidence));
} catch (error) {
  console.error(error.stack || error.message);
  process.exit(1);
}

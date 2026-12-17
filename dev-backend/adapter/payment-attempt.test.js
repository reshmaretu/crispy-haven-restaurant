import assert from "node:assert/strict";
import { test } from "node:test";
import { validatePaymentDemoBaseUrl } from "./config.js";
import {
  configureOrderLockRedis,
  getCommittedReceipt,
  getEWalletDemoStatus,
  getPaymentAttemptQr,
  payOrder,
  startPaymentAttempt,
  submitEWalletDemoResult
} from "./order-service.js";
import {
  getPaymentAttemptQrHandler,
  getEWalletDemoStatusHandler,
  simulateCardPaymentAttemptHandler,
  startPaymentAttemptHandler,
  submitEWalletDemoResultHandler
} from "./routes/orders.js";

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test("payment demo URL requires a configured HTTPS host and rejects local or credentialed URLs", () => {
  assert.equal(validatePaymentDemoBaseUrl("https://cashier-demo.example.test"), true);
  assert.equal(validatePaymentDemoBaseUrl("http://cashier-demo.example.test"), false);
  assert.equal(validatePaymentDemoBaseUrl("https://localhost"), false);
  assert.equal(validatePaymentDemoBaseUrl("https://user:pass@cashier-demo.example.test"), false);
  assert.equal(validatePaymentDemoBaseUrl("https://cashier-demo.example.test/?next=other"), false);
});

test("E-Wallet attempt returns the approved cashier summary without its capability", async () => {
  configureOrderLockRedis({
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    }
  });

  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          sales_order: "SO-DEMO",
          payment_attempt: "PA-DEMO",
          payment_method: "E-Wallet",
          payment_status: "Pending",
          amount: 10,
          currency: "PHP",
          expires_at_utc: "2026-12-05T16:00:00Z",
          simulated: true,
          replayed: false
        }
      })
    };
  };

  try {
    const result = await startPaymentAttempt(
      "SO-DEMO",
      { method: "E-Wallet", idempotencyKey: "demo-payment-001" },
      {
        username: "cashier@example.test",
        role: "cashier",
        frappeSessionCookie: "sid=test-cashier-session"
      }
    );

    assert.deepEqual(result, {
      attemptId: "PA-DEMO",
      method: "E-Wallet",
      state: "PENDING",
      amount: 10,
      grossTotal: 10,
      vatExemptSales: 0,
      discountAmount: 0,
      discountType: "NONE",
      discountIdVerified: false,
      netAmountPayable: 10,
      currency: "PHP",
      expiresAt: "2026-12-05T16:00:00Z",
      is_simulated: true,
      replayed: false
    });
    assert.equal(request.options.headers.Cookie, "sid=test-cashier-session");
    assert.equal(request.options.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(request.options.body), {
      sales_order: "SO-DEMO",
      payment_method: "E-Wallet",
      idempotency_key: "demo-payment-001",
      actor_user: "cashier@example.test",
      discount_type: "NONE",
      discount_id_number: "",
      discount_id_verified: false
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("discounted E-Wallet attempts bind the ID and server-calculated payable amount", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          sales_order: "SO-DISCOUNT",
          payment_attempt: "PA-DISCOUNT",
          payment_method: "E-Wallet",
          payment_status: "Pending",
          amount: 80,
          gross_total: 112,
          discount_type: "SENIOR",
          vat_exempt_sales: 100,
          discount_amount: 20,
          discount_id_verified: true,
          net_amount_payable: 80,
          currency: "PHP",
          expires_at_utc: "2026-12-05T16:00:00Z",
          simulated: true,
          replayed: false
        }
      })
    };
  };

  try {
    const result = await startPaymentAttempt(
      "SO-DISCOUNT",
      {
        method: "E-Wallet",
        idempotencyKey: "discounted-wallet-001",
        discountType: "SENIOR",
        discountId: "SENIOR-123456",
        discountIdVerified: true
      },
      {
        username: "cashier@example.test",
        role: "cashier",
        frappeSessionCookie: "sid=test-cashier-session"
      }
    );

    assert.equal(result.amount, 80);
    assert.equal(result.grossTotal, 112);
    assert.equal(result.vatExemptSales, 100);
    assert.equal(result.discountAmount, 20);
    assert.equal(result.discountType, "SENIOR");
    assert.equal(result.discountIdVerified, true);
    assert.equal(result.netAmountPayable, 80);
    assert.equal("discountIdNumber" in result, false);
    assert.deepEqual(JSON.parse(request.options.body), {
      sales_order: "SO-DISCOUNT",
      payment_method: "E-Wallet",
      idempotency_key: "discounted-wallet-001",
      actor_user: "cashier@example.test",
      discount_type: "SENIOR",
      discount_id_number: "SENIOR-123456",
      discount_id_verified: true
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("legacy payment route cannot bypass attempt-bound Card and E-Wallet flows", async () => {
  const originalFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = async () => {
    fetched = true;
    throw new Error("unexpected legacy payment request");
  };
  try {
    for (const paymentType of ["Card", "E-Wallet", "Maya QR"]) {
      await assert.rejects(
        payOrder(
          {
            order_id: "SO-TEST",
            payment_type: paymentType,
            idempotency_key: "legacy-payment-key",
            cash_received_confirmed: false
          },
          {
            username: "cashier@example.test",
            frappeSessionCookie: "sid=cashier-session"
          }
        ),
        (error) =>
          error.status === 409 &&
          error.code === "PAYMENT_METHOD_REQUIRES_ATTEMPT"
      );
    }
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("E-Wallet QR service returns the attempt-bound payload and expiry", async () => {
  const originalFetch = globalThis.fetch;
  const qrPayload = { attemptId: "PA-DEMO", capability: "b".repeat(64) };
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          qr_payload: JSON.stringify(qrPayload),
          expires_at_utc: "2026-12-05T16:00:00Z"
        }
      })
    };
  };

  try {
    const user = {
      username: "cashier@example.test",
      role: "cashier",
      frappeSessionCookie: "sid=test-cashier-session"
    };
    const result = await getPaymentAttemptQr("SO-DEMO", "PA-DEMO", user);
    assert.deepEqual(result, {
      qrPayload: JSON.stringify(qrPayload),
      expiresAt: "2026-12-05T16:00:00Z"
    });
    assert.match(request.url, /get_demo_payment_qr_payload$/);
    assert.equal(request.options.method, "POST");
    assert.equal(request.options.headers.Cookie, "sid=test-cashier-session");
    assert.deepEqual(JSON.parse(request.options.body), {
      sales_order: "SO-DEMO",
      payment_attempt: "PA-DEMO",
      actor_user: "cashier@example.test"
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("E-Wallet QR service rejects malformed or cross-attempt capabilities", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      message: {
        qr_payload: JSON.stringify({
          attemptId: "PA-OTHER",
          capability: "b".repeat(64)
        }),
        expires_at_utc: "2026-12-05T16:00:00Z"
      }
    })
  });

  try {
    await assert.rejects(
      getPaymentAttemptQr("SO-DEMO", "PA-DEMO", {
        username: "cashier@example.test",
        frappeSessionCookie: "sid=test-cashier-session"
      }),
      /invalid payment QR payload/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("E-Wallet QR handler rejects request bodies", async () => {
  const response = responseRecorder();
  await getPaymentAttemptQrHandler(
    {
      params: { id: "SO-DEMO", attemptId: "PA-DEMO" },
      body: { capability: "client-supplied" },
      user: {}
    },
    response
  );
  assert.equal(response.statusCode, 400);
});

test("E-Wallet QR handler returns only the approved payload and expiry", async () => {
  const originalFetch = globalThis.fetch;
  const qrPayload = { attemptId: "PA-DEMO", capability: "c".repeat(64) };
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      message: {
        qr_payload: JSON.stringify(qrPayload),
        expires_at_utc: "2026-12-05T16:00:00Z"
      }
    })
  });

  try {
    const response = responseRecorder();
    await getPaymentAttemptQrHandler(
      {
        params: { id: "SO-DEMO", attemptId: "PA-DEMO" },
        body: {},
        user: {
          username: "cashier@example.test",
          frappeSessionCookie: "sid=test-cashier-session"
        }
      },
      response
    );
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, {
      qrPayload: JSON.stringify(qrPayload),
      expiresAt: "2026-12-05T16:00:00Z"
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("E-Wallet demo result sends only the attempt-bound capability server-to-server", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          payment_attempt: "PA-DEMO",
          payment_method: "E-Wallet",
          payment_status: "Simulated",
          amount: 10,
          currency: "PHP",
          simulated: true,
          expires_at_utc: "2026-12-05T16:00:00Z",
          resolved_at_utc: "2026-12-05T15:59:00Z"
        }
      })
    };
  };

  try {
    const result = await submitEWalletDemoResult("PA-DEMO", "a".repeat(64));
    assert.deepEqual(result, {
      attemptId: "PA-DEMO",
      state: "SUCCEEDED",
      is_simulated: true,
      resolvedAt: "2026-12-05T15:59:00Z"
    });
    assert.match(request.url, /submit_demo_payment_result$/);
    assert.equal(request.options.headers.Cookie, undefined);
    assert.deepEqual(JSON.parse(request.options.body), {
      payment_attempt: "PA-DEMO",
      demo_capability: "a".repeat(64)
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("E-Wallet status is capability-bound and exposes only the approved state", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return {
      ok: true,
      status: 200,
      json: async () => ({       message: { state: "ORDER_PAYMENT_RECORDED" } })
    };
  };

  try {
    const result = await getEWalletDemoStatus("PA-DEMO", "a".repeat(64));
    assert.deepEqual(result, { attemptId: "PA-DEMO", state: "ORDER_PAYMENT_RECORDED" });
    assert.match(request.url, /get_demo_payment_attempt_status/);
    assert.equal(request.options.method, "POST");
    assert.deepEqual(JSON.parse(request.options.body), {
      payment_attempt: "PA-DEMO",
      demo_capability: "a".repeat(64)
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("payment attempt handlers reject actor fields and client-controlled Card outcomes", async () => {
  const startResponse = responseRecorder();
  await startPaymentAttemptHandler(
    {
      params: { id: "SO-DEMO" },
      body: { method: "E-Wallet", idempotencyKey: "demo-payment-001", actor: "Administrator" },
      user: {}
    },
    startResponse
  );
  assert.equal(startResponse.statusCode, 400);

  const cardResponse = responseRecorder();
  await simulateCardPaymentAttemptHandler(
    {
      params: { id: "SO-DEMO", attemptId: "PA-DEMO" },
      body: { result: "SUCCESS" },
      user: {}
    },
    cardResponse
  );
  assert.equal(cardResponse.statusCode, 400);
});

test("payment attempt handler accepts approved Senior/PWD discount fields", async () => {
  configureOrderLockRedis({
    async set() {
      return "OK";
    },
    async eval() {
      return 1;
    }
  });
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          payment_attempt: "PA-DISCOUNT",
          payment_method: "E-Wallet",
          payment_status: "Pending",
          amount: 80,
          gross_total: 112,
          vat_exempt_sales: 100,
          discount_amount: 20,
          discount_type: "SENIOR",
          discount_id_verified: true,
          net_amount_payable: 80,
          currency: "PHP",
          simulated: true,
          expires_at_utc: "2026-12-12T06:00:00Z",
          replayed: false
        }
      })
    };
  };

  try {
    const response = responseRecorder();
    await startPaymentAttemptHandler(
      {
        params: { id: "SO-DISCOUNT" },
        body: {
          method: "E-Wallet",
          idempotencyKey: "discounted-wallet-001",
          discountType: "SENIOR",
          discountId: "SENIOR-123456",
          discountIdVerified: true
        },
        user: {
          username: "cashier@example.test",
          role: "cashier",
          frappeSessionCookie: "sid=test-cashier-session"
        }
      },
      response
    );

    assert.equal(response.statusCode, 201);
    assert.equal(response.body.discountType, "SENIOR");
    assert.equal(response.body.netAmountPayable, 80);
    assert.match(request.url, /start_payment_attempt$/);
    assert.deepEqual(JSON.parse(request.options.body), {
      sales_order: "SO-DISCOUNT",
      payment_method: "E-Wallet",
      idempotency_key: "discounted-wallet-001",
      actor_user: "cashier@example.test",
      discount_type: "SENIOR",
      discount_id_number: "SENIOR-123456",
      discount_id_verified: true
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("E-Wallet result handler rejects client-supplied result fields", async () => {
  const response = responseRecorder();
  await submitEWalletDemoResultHandler(
    {
      params: { attemptId: "PA-DEMO" },
      body: { result: "SUCCESS" },
      get() {
        return "";
      }
    },
    response
  );
  assert.equal(response.statusCode, 400);

  const missingCapabilityResponse = responseRecorder();
  await submitEWalletDemoResultHandler(
    {
      params: { attemptId: "PA-DEMO" },
      body: {},
      get() {
        return "";
      }
    },
    missingCapabilityResponse
  );
  assert.equal(missingCapabilityResponse.statusCode, 401);
  assert.deepEqual(missingCapabilityResponse.body, {
    error: {
      code: "INVALID_CAPABILITY",
      message: "Capability is missing or invalid"
    }
  });
});

test("E-Wallet result handler reads capability from Authorization and sends no outcome", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: {
          payment_attempt: "PA-DEMO",
          payment_method: "E-Wallet",
          payment_status: "Simulated",
          amount: 10,
          currency: "PHP",
          simulated: true,
          resolved_at_utc: "2026-12-05T15:59:00Z"
        }
      })
    };
  };

  try {
    const response = responseRecorder();
    await submitEWalletDemoResultHandler(
      {
        params: { attemptId: "PA-DEMO" },
        body: {},
        get(name) {
          return name === "authorization"
            ? `EWalletCapability ${"a".repeat(64)}`
            : "";
        }
      },
      response
    );

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, {
      attemptId: "PA-DEMO",
      state: "SUCCEEDED",
      is_simulated: true,
      resolvedAt: "2026-12-05T15:59:00Z"
    });
    assert.match(request.url, /submit_demo_payment_result$/);
    assert.deepEqual(JSON.parse(request.options.body), {
      payment_attempt: "PA-DEMO",
      demo_capability: "a".repeat(64)
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("E-Wallet status handler requires a capability and returns only current state", async () => {
  const missingCapabilityResponse = responseRecorder();
  await getEWalletDemoStatusHandler(
    {
      params: { attemptId: "PA-DEMO" },
      body: {},
      get() {
        return "";
      }
    },
    missingCapabilityResponse
  );
  assert.equal(missingCapabilityResponse.statusCode, 401);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: { state: "EXPIRED" } })
  });
  try {
    const response = responseRecorder();
    await getEWalletDemoStatusHandler(
      {
        params: { attemptId: "PA-DEMO" },
        body: {},
        get(name) {
          return name === "authorization"
            ? `EWalletCapability ${"a".repeat(64)}`
            : "";
        }
      },
      response
    );
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { attemptId: "PA-DEMO", state: "EXPIRED" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("simulated receipts use only the approved print projection and internal marker", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      message: {
        sales_order: "SO-DEMO",
        public_order_number: "opaque-order-number",
        sales_invoice: "INV-DEMO",
        issued_at_utc: "2026-12-06T02:00:00Z",
        simulated: true,
        simulation_label: "SIMULATED — NOT PROVIDER SETTLED",
        items: [{
          item_code: "BURGER",
          item_name: "Burger",
          quantity: 1,
          unit_price: 100,
          amount: 100
        }],
        currency: "PHP",
        net_total: 100,
        tax_total: 0,
        total: 100,
        payment_method: "Card",
        tenders: [{
          method: "Card",
          amount: 100,
          gross_total: 100,
          vat_exempt_sales: 0,
          discount_amount: 0,
          discount_type: "NONE",
          discount_id_number: "",
          discount_id_verified: false,
          net_amount_payable: 100,
          cash_tendered: 0
        }],
        change_due: 0,
      }
    })
  });

  try {
    const result = await getCommittedReceipt("SO-DEMO", {
      username: "cashier@example.test",
      frappeSessionCookie: "sid=test-cashier-session"
    });

    assert.deepEqual(result, {
      orderId: "SO-DEMO",
      publicOrderNumber: "opaque-order-number",
      invoiceNumber: "INV-DEMO",
      issuedAt: "2026-12-06T02:00:00Z",
      currency: "PHP",
      grossTotal: 100,
      vatAmount: 0,
      vatExemptAmount: 0,
      discountAmount: 0,
      discountType: "NONE",
      discountIdNumber: "",
      discountIdVerified: false,
      netAmountPayable: 100,
      items: [{
        itemCode: "BURGER",
        itemName: "Burger",
        quantity: 1,
        unitPrice: 100,
        lineTotal: 100
      }],
      totals: { subtotal: 100, tax: 0, total: 100 },
      tenders: [{ method: "Card", amount: 100, cashTendered: 0 }],
      cashTendered: 0,
      is_simulated: true,
      simulationLabel: "SIMULATED — NOT PROVIDER SETTLED"
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

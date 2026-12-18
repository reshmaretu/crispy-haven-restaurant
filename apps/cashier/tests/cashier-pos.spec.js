import { expect, test } from "@playwright/test";

const menuPayload = {
  categories: [{ id: "chicken", label: "Chicken" }, { id: "drinks", label: "Drinks" }],
  menu: [
    { id: "CH-001", name: "Crispy Chicken", category: "chicken", price: 179, inStock: true, qtyAvailable: 8, desc: "Rice and gravy", image: null },
    { id: "DR-001", name: "Iced Tea", category: "drinks", price: 45, inStock: true, qtyAvailable: 20, desc: "", image: null }
  ]
};

const initialOrders = [{
  id: "1013",
  orderType: "dine-in",
  items: [{ id: "CH-001", name: "Crispy Chicken", price: 179, quantity: 1 }],
  total: 179,
  paymentStatus: "pending",
  fulfillmentStatus: "received",
  createdAt: new Date().toISOString()
}];

async function authenticate(page, orderOverrides = {}, demoOutcome = "SUCCEEDED", orderList = null) {
  const orders = structuredClone(initialOrders);
  Object.assign(orders[0], orderOverrides);
  const demoAttempts = new Map();
  let demoAttemptSequence = 0;
  await page.route("**/api/v1/auth/login", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ token: "playwright-test-token", user: { name: "Test Cashier", username: "test", role: "cashier" } })
  }));
  await page.route("**/api/v1/auth/logout", (route) => route.fulfill({ status: 200, json: {} }));
  await page.route("**/api/v1/menu", (route) => route.fulfill({ status: 200, json: menuPayload }));
  await page.route("**/api/v1/orders/*/payment-attempts", async (route) => {
    const body = route.request().postDataJSON();
    const orderId = new URL(route.request().url()).pathname.split("/").at(-2);
    const grossCents = 17900;
    const vatExemptCents = Math.round(grossCents / 1.12);
    const discountCents = body.discountType === "NONE" ? 0 : Math.round(vatExemptCents * 0.2);
    const amountCents = body.discountType === "NONE"
      ? grossCents
      : vatExemptCents - discountCents;
    const attempt = {
      attemptId: `PA-${orderId}-${++demoAttemptSequence}`,
      orderId,
      method: body.method,
      state: "PENDING",
      amount: amountCents / 100,
      grossTotal: grossCents / 100,
      vatExemptSales: body.discountType === "NONE" ? 0 : vatExemptCents / 100,
      discountAmount: discountCents / 100,
      discountType: body.discountType || "NONE",
      discountIdVerified: body.discountIdVerified === true,
      netAmountPayable: amountCents / 100,
      currency: "PHP",
      is_simulated: true,
      expiresAt: new Date(Date.now() + 600_000).toISOString()
    };
    demoAttempts.set(attempt.attemptId, attempt);
    await route.fulfill({ status: 201, json: attempt });
  });
  await page.route("**/api/v1/orders/*/payment-attempts/*/qr", async (route) => {
    const attemptId = new URL(route.request().url()).pathname.split("/").at(-2);
    await route.fulfill({
      status: 200,
      json: {
        qrPayload: JSON.stringify({ attemptId, capability: "a".repeat(64) }),
        expiresAt: new Date(Date.now() + 600_000).toISOString()
      }
    });
  });
  await page.route("**/api/v1/orders/*/payment-attempts/*/cancel", async (route) => {
    const attemptId = new URL(route.request().url()).pathname.split("/").at(-2);
    const attempt = demoAttempts.get(attemptId);
    if (attempt) attempt.state = "CANCELED";
    await route.fulfill({ status: 200, json: attempt });
  });
  await page.route("**/api/v1/orders/*/payment-attempts/*/simulate-card", async (route) => {
    const attemptId = new URL(route.request().url()).pathname.split("/").at(-2);
    const attempt = demoAttempts.get(attemptId);
    if (attempt) {
      attempt.state = demoOutcome;
      if (demoOutcome === "SUCCEEDED") {
        const order = orders.find((item) => String(item.id) === attempt.orderId);
        if (order) {
          order.paymentStatus = "paid";
          order.paymentMethod = "Card";
        }
      }
    }
    await route.fulfill({ status: 200, json: attempt });
  });
  await page.route("**/api/v1/demo/payment-attempts/*/result", async (route) => {
    const attemptId = new URL(route.request().url()).pathname.split("/").at(-2);
    const attempt = demoAttempts.get(attemptId);
    if (route.request().headers().authorization !== `EWalletCapability ${"a".repeat(64)}` || !attempt) {
      await route.fulfill({ status: 401, json: { error: { code: "INVALID_CAPABILITY", message: "Capability is missing or invalid" } } });
      return;
    }
    attempt.state = demoOutcome;
    if (demoOutcome === "SUCCEEDED") {
      const order = orders.find((item) => String(item.id) === attempt.orderId);
      if (order) {
        order.paymentStatus = "paid";
        order.paymentMethod = "E-Wallet";
      }
    }
    await route.fulfill({ status: 200, json: { attemptId, state: attempt.state, is_simulated: true } });
  });
  await page.route("**/api/v1/orders/*/payment-attempts/*", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const attemptId = new URL(route.request().url()).pathname.split("/").at(-1);
    const attempt = demoAttempts.get(attemptId);
    await route.fulfill({ status: attempt ? 200 : 404, json: attempt || { error: "Not found" } });
  });
  await page.route("**/api/v1/orders/pay", async (route) => {
    const body = route.request().postDataJSON();
    const order = orders.find((item) => String(item.id) === String(body.order_id));
    if (order) {
      order.paymentStatus = "paid";
      order.paymentMethod = body.payment_type;
    }
    await route.fulfill({
      status: 200,
      json: {
        order_id: String(body.order_id),
        payment_status: "PAID",
        payment_type: body.payment_type,
        cash_tendered: body.cash_tendered,
        change_due: body.change_due,
        grossTotal: 179,
        vatAmount: 19.18,
        vatExemptAmount: 0,
        discountAmount: 0,
        netAmountPayable: 179,
        receipt: {
          receipt_number: `R-${body.order_id}`,
          restaurant_name: "Crispy Haven",
          header: { date_time: new Date().toISOString(), branch: "Test Branch", cashier_name: "Test Cashier" },
          items: [{ id: "CH-001", item_name: "Crispy Chicken", unit_price: 179, quantity: 1 }],
          breakdown: {
            gross_total: 179,
            vat_amount: 19.18,
            vat_exempt_sales: 0,
            senior_pwd_discount: 0,
            discount_type: "NONE",
            net_amount_payable: 179,
            payment_type: body.payment_type,
            tendered_cash: body.cash_tendered,
            change_due: body.change_due
          }
        }
      }
    });
  });
  await page.route("**/api/v1/orders/*/refund", async (route) => {
    const body = route.request().postDataJSON();
    const order = orders.find((item) => String(item.id) === String(route.request().url().split("/").slice(-2, -1)[0]));
    if (order) order.paymentStatus = "refunded";
    await route.fulfill({
      status: 200,
      json: {
        order: {
          payment_status: "REFUNDED",
          refund: {
            credit_note: "SINV-RET-TEST",
            payment_entry: "ACC-PAY-RET-TEST",
            amount: 179,
            simulated: false
          }
        }
      }
    });
  });
  await page.route("**/api/v1/orders", async (route) => {
    if (route.request().method() === "POST") {
      orders.unshift({
        id: "1014",
        orderType: "dine-in",
        items: [{ id: "CH-001", name: "Crispy Chicken", price: 179, quantity: 1 }],
        total: 179,
        paymentStatus: "pending",
        fulfillmentStatus: "received",
        createdAt: new Date().toISOString()
      });
      await route.fulfill({ status: 201, json: { orderId: "1014", paymentStatus: "pending", fulfillmentStatus: "received" } });
      return;
    }
    await route.fulfill({ status: 200, json: { orders: orderList || orders } });
  });

  await page.goto("/");
  await page.getByLabel("Username").fill("test");
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  return orders;
}

async function waitForStableBoxes(page, selectors) {
  let previous = null;
  let stableSamples = 0;
  await expect.poll(async () => {
    const boxes = await Promise.all(selectors.map((selector) => page.locator(selector).boundingBox()));
    if (boxes.some((box) => !box)) return false;
    const current = boxes.flatMap(({ x, y, width, height }) => [x, y, width, height]);
    if (previous && current.every((value, index) => Math.abs(value - previous[index]) < 0.2)) {
      stableSamples += 1;
    } else {
      stableSamples = 0;
    }
    previous = current;
    return stableSamples >= 4;
  }, { intervals: [50, 100], timeout: 5_000 }).toBe(true);
}

test("renders a responsive three-panel POS with live menu and order queue", async ({ page }) => {
  await authenticate(page);

  const header = page.locator(".cashier-header");
  const brand = header.locator(".cashier-header-center");
  await expect(header.locator(".cashier-header-title")).toHaveText("Cashier POS");
  await expect(header.locator(".cashier-header-subtitle")).toHaveText("Payment desk");
  const headerBox = await header.boundingBox();
  const brandBox = await brand.boundingBox();
  if (!headerBox || !brandBox) throw new Error("Cashier header was not laid out.");
  expect(Math.abs(
    brandBox.y + brandBox.height / 2 - (headerBox.y + headerBox.height / 2)
  )).toBeLessThan(2);

  await expect(page.getByRole("heading", { name: "Order Queue" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Products" })).toBeVisible();
  await page.getByRole("button", { name: /#1013/ }).click();
  await expect(page.getByRole("heading", { name: "#1013" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Crispy Chicken" })).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Payment method selection" })).toHaveCount(0);
  await expect(page.locator(".order-card.is-active")).toHaveCSS("border-top-color", "rgb(217, 119, 6)");

  const panels = page.locator(".order-list-panel, .product-catalog-panel, .order-details-panel");
  await expect(panels).toHaveCount(3);
  for (const panel of await panels.all()) {
    const box = await panel.boundingBox();
    expect(box?.width).toBeGreaterThan(240);
    expect(box?.height).toBeGreaterThan(300);
  }
});

test("maps the server order projection into a cashier-ready order queue", async ({ page }) => {
  const publicOrderNumber = "CH-TEST-QR-01";
  await authenticate(page, {}, "SUCCEEDED", [{
    orderId: "SAL-ORD-TEST-00001",
    displayOrderNumber: "00001",
    publicOrderNumber,
    status: "Awaiting Payment",
    orderType: "Dine-in",
    createdAt: new Date().toISOString(),
    total: 10000,
    currency: "PHP",
    paymentState: "PENDING",
    items: [{
      itemCode: "LOYAL-TEST",
      itemName: "Loyal Test Item",
      quantity: 1,
      unitPrice: 10000,
      amount: 10000
    }]
  }]);

  const orderCard = page.getByRole("button", { name: /#00001/ });
  await expect(orderCard).toContainText("Awaiting payment");
  await orderCard.click();
  await expect(page.getByRole("heading", { name: "#00001" })).toBeVisible();
  await expect(page.locator(".order-items")).toContainText("Loyal Test Item");
  await expect(page.getByRole("button", { name: "Charge ₱10,000.00" })).toBeEnabled();
  await expect(page.getByRole("button", { name: new RegExp(publicOrderNumber) })).toHaveCount(0);
});

test("saves existing unpaid-order edits through the order API", async ({ page }) => {
  const orders = await authenticate(page);
  await page.route("**/api/v1/orders/1013", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    expect(route.request().postDataJSON()).toEqual({
      items: [{ id: "CH-001", quantity: 2 }]
    });
    orders[0].items[0].quantity = 2;
    orders[0].total = 358;
    await route.fulfill({ status: 200, json: { order: { order_id: "1013" } } });
  });

  await page.getByRole("button", { name: /#1013/ }).click();
  await expect(page.getByRole("button", { name: "Remove one Crispy Chicken" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save order changes" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add one Crispy Chicken" }).click();
  await expect(page.getByRole("button", { name: "Save order changes" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Charge ₱358.00" })).toBeDisabled();

  const updateRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/orders/1013") && request.method() === "PATCH"
  );
  await page.getByRole("button", { name: "Save order changes" }).click();
  await updateRequest;
  await expect(page.getByRole("button", { name: "Save order changes" })).toHaveCount(0);
  await expect(page.getByLabel("2 Crispy Chicken")).toBeVisible();
});

test("shows an ERPNext-confirmed advance as recorded without claiming it is fully paid", async ({ page }) => {
  await authenticate(page, {}, "SUCCEEDED", [{
    orderId: "SAL-ORD-2026-00002",
    displayOrderNumber: "00002",
    status: "Awaiting Kitchen",
    orderType: "Dine-in",
    createdAt: new Date().toISOString(),
    total: 149,
    paymentState: "ADVANCE_CONFIRMED",
    paymentMethod: "Cash",
    items: [{
      itemCode: "BEEF-STEAK",
      itemName: "Beef Steak",
      quantity: 1,
      unitPrice: 149,
      amount: 149
    }]
  }]);

  await page.getByRole("radio", { name: "All", exact: true }).click();
  const orderCard = page.getByRole("button", { name: /#00002/ });
  await expect(orderCard).toContainText("Payment recorded");
  await expect(orderCard).not.toContainText("Payment status unknown");
  await orderCard.click();
  await expect(page.getByText("A verified ERPNext advance is recorded.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Charge/ })).toHaveCount(0);
});

test("Ready queue shows paid READY orders for handover and centers its confirmation dialog", async ({ page }) => {
  const publicOrderNumber = "opaque-ready-reference";
  await authenticate(page, {}, "SUCCEEDED", [{
    orderId: "SAL-ORD-TEST-00042",
    displayOrderNumber: "00042",
    publicOrderNumber,
    status: "Ready",
    orderType: "Take-out",
    createdAt: new Date().toISOString(),
    total: 179,
    currency: "PHP",
    paymentState: "SIMULATED",
    items: [{
      itemCode: "CH-001",
      itemName: "Crispy Chicken",
      quantity: 1,
      unitPrice: 179,
      amount: 179
    }]
  }]);

  await expect(page.getByRole("button", { name: /#00042/ })).toHaveCount(0);
  await page.getByRole("radio", { name: "Ready", exact: true }).click();
  const readyOrder = page.getByRole("button", { name: /#00042/ });
  await expect(readyOrder).toBeVisible();
  await expect(readyOrder).toContainText("Ready");
  await readyOrder.click();
  await page.getByRole("button", { name: "Hand over: complete" }).click();

  const dialog = page.getByRole("dialog", { name: "Complete hand-over?" });
  await expect(dialog).toBeVisible();
  const dialogBox = await dialog.boundingBox();
  const viewport = page.viewportSize();
  if (!dialogBox || !viewport) throw new Error("Handover dialog geometry was unavailable.");
  expect(Math.abs(dialogBox.x + dialogBox.width / 2 - viewport.width / 2)).toBeLessThan(2);
  expect(Math.abs(dialogBox.y + dialogBox.height / 2 - viewport.height / 2)).toBeLessThan(2);
});

test("creates a server-priced order from a new walk-in ticket", async ({ page }) => {
  await authenticate(page);

  const createRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/orders") && request.method() === "POST"
  );
  await page.getByRole("button", { name: "New order" }).click();
  await page.getByRole("button", { name: "Add Crispy Chicken to ticket" }).click();
  await expect(page.getByText("Crispy Chicken", { exact: true }).last()).toBeVisible();
  await page.getByRole("button", { name: /Create order/ }).click();

  const request = await createRequest;
  expect(request.postDataJSON()).toMatchObject({
    orderType: "dine-in",
    items: [{ id: "CH-001", quantity: 1 }]
  });
  await expect(page.getByRole("heading", { name: "#1014" })).toBeVisible();
});

test("edits item quantities on an unsubmitted ticket in the right-hand panel", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: "New order" }).click();
  await page.getByRole("button", { name: "Add Crispy Chicken to ticket" }).click();
  await page.getByRole("button", { name: "Add one Crispy Chicken" }).click();

  await expect(page.getByLabel("2 Crispy Chicken")).toBeVisible();
  await expect(page.locator(".cart-summary .net-line number-flow-react"))
    .toHaveAttribute("data", /358\.00/);
  await expect(page.getByRole("button", { name: /Create order/ })).toBeVisible();
});

test("edits unpaid order items locally and blocks charging while the draft differs", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();

  await page.getByRole("button", { name: "Add one Crispy Chicken" }).click();
  await expect(page.getByLabel("2 Crispy Chicken")).toBeVisible();
  await page.getByRole("button", { name: "Remove one Crispy Chicken" }).click();
  await expect(page.getByLabel("1 Crispy Chicken")).toBeVisible();
  await expect(page.getByRole("button", { name: "Charge ₱179.00" })).toBeEnabled();

  await page.getByRole("button", { name: "Add Iced Tea to ticket" }).click();
  await expect(page.locator(".ticket-edit-note")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove Iced Tea" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Charge ₱224.00" })).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: /valid Senior\/PWD|Unpaid order|edit quantities/i })).toHaveCount(0);

  await page.getByRole("button", { name: "Remove Iced Tea" }).click();
  await expect(page.locator(".ticket-edit-note")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Charge ₱179.00" })).toBeEnabled();
});

test("requires cashier ID inspection and starts a discounted simulated E-Wallet attempt", async ({ page }) => {
  const attemptRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/payment-attempts") && request.method() === "POST") {
      attemptRequests.push(request.postDataJSON());
    }
  });
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("radio", { name: "Senior Citizen" }).click();
  await page.getByLabel("Senior Citizen ID").fill("SC-001234");

  await expect(page.locator(".draft-payment-warning"))
    .toContainText("Cashier must inspect the original ID");
  await expect(page.locator(".charge-button")).toBeDisabled();
  await page.getByLabel("I inspected and verified the original ID").check();
  await expect(page.getByRole("button", { name: "Charge ₱127.86" })).toBeEnabled();
  await page.getByRole("button", { name: "Charge ₱127.86" }).click();
  await page.getByRole("button", { name: /E-Wallet · SIMULATED/ }).click();

  await expect(page.locator(".terminal-wallet__qr svg")).toBeVisible();
  await expect.poll(() => page.locator(".terminal-wallet__amount number-flow-react").evaluate((element) =>
    JSON.parse(element.getAttribute("data")).valueAsString
  )).toBe("₱127.86");
  expect(attemptRequests).toHaveLength(1);
  expect(attemptRequests[0]).toMatchObject({
    method: "E-Wallet",
    discountType: "SENIOR",
    discountId: "SC-001234",
    discountIdVerified: true
  });
});

test("submits the server-calculated Senior discount through Cash tender", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("radio", { name: "Senior Citizen" }).click();
  await page.getByLabel("Senior Citizen ID").fill("SC-001234");
  await page.getByLabel("I inspected and verified the original ID").check();
  await page.getByRole("button", { name: "Charge ₱127.86" }).click();
  await page.getByRole("button", { name: "Cash Payment" }).click();
  await expect(page.locator(".terminal-cash-due number-flow-react")).toHaveAttribute(
    "data",
    /"valueAsString":"₱127\.86"/
  );
  await page.getByRole("button", { name: "Exact ₱127.86" }).click();

  const paymentRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/orders/pay") && request.method() === "POST"
  );
  await page.locator(".terminal-cash-actions .terminal-wallet__confirm").click();

  expect((await paymentRequest).postDataJSON()).toMatchObject({
    order_id: "1013",
    payment_type: "Cash",
    cash_tendered: 127.86,
    discountType: "SENIOR",
    discountId: "SC-001234",
    discountIdVerified: true
  });
});

test("starts a discounted simulated Card attempt with the discounted amount", async ({ page }) => {
  const attemptRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/payment-attempts") && request.method() === "POST") {
      attemptRequests.push(request.postDataJSON());
    }
  });
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("radio", { name: "Senior Citizen" }).click();
  await page.getByLabel("Senior Citizen ID").fill("SC-001234");
  await page.getByLabel("I inspected and verified the original ID").check();
  await page.getByRole("button", { name: "Charge ₱127.86" }).click();
  await page.getByRole("button", { name: /Card · SIMULATED/ }).click();

  await expect(page.locator(".mock-payment-card")).toBeVisible();
  await expect.poll(() => page.locator(".terminal-order-amount number-flow-react").evaluate((element) =>
    JSON.parse(element.getAttribute("data")).valueAsString
  )).toBe("₱127.86");
  expect(attemptRequests).toHaveLength(1);
  expect(attemptRequests[0]).toMatchObject({
    method: "Card",
    discountType: "SENIOR",
    discountId: "SC-001234",
    discountIdVerified: true
  });
});

test("Cashier cannot refund a non-completed order or cancel a paid order", async ({ page }) => {
  await authenticate(page, {
    paymentStatus: "paid",
    fulfillmentStatus: "ready"
  });
  await page.getByRole("radio", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /#1013/ }).click();
  await expect(page.getByRole("button", { name: /Refund full amount|Cancel order|Cashier Manager|Kitchen Lead|Application Admin/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Hand over: complete" })).toBeVisible();
});

test("Cashier cancels an eligible unpaid order only after reason and confirmation", async ({ page }) => {
  const orders = await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Cancel order" }).click();

  const dialog = page.getByRole("dialog", { name: "Cancel unpaid order?" });
  const confirmButton = dialog.getByRole("button", { name: "Cancel unpaid order" });
  await expect(dialog).toBeVisible();
  await expect(confirmButton).toBeDisabled();
  await dialog.getByLabel("Reason (required)").fill("Customer requested cancellation.");
  await expect(confirmButton).toBeDisabled();
  await dialog.getByLabel("I confirm this unpaid order should be cancelled.").check();
  await expect(confirmButton).toBeEnabled();

  await page.route("**/api/v1/orders/1013/void", async (route) => {
    orders[0].fulfillmentStatus = "cancelled";
    await route.fulfill({
      status: 200,
      json: { orderId: "1013", status: "Voided", updatedAt: new Date().toISOString() }
    });
  });
  const voidRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/orders/1013/void") && request.method() === "POST"
  );
  await confirmButton.click();
  const voidRequest = await voidRequestPromise;
  expect(voidRequest.postDataJSON()).toMatchObject({
    reason: "Customer requested cancellation.",
    idempotencyKey: expect.stringMatching(/^[A-Za-z0-9._:-]{8,128}$/)
  });

  await expect(page.getByText("Order cancelled", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Charge/ })).toHaveCount(0);
});

test("Cashier may only confirm a full refund after order completion", async ({ page }) => {
  const orders = await authenticate(page, {
    paymentStatus: "paid",
    fulfillmentStatus: "completed",
    paymentMethod: "Cash"
  });
  await page.getByRole("radio", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Refund full amount" }).click();

  const dialog = page.getByRole("dialog", { name: "Confirm full refund" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Partial refunds are not supported/)).toBeVisible();
  await dialog.getByLabel("Reason (required)").fill("Customer request");
  await expect(dialog.getByRole("button", { name: "Refund ₱179.00" })).toBeDisabled();
  await dialog.getByLabel("I confirm a full refund for this completed order.").check();

  const refundRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/orders/1013/refund") && request.method() === "POST"
  );
  await dialog.getByRole("button", { name: "Refund ₱179.00" }).click();
  const request = await refundRequest;
  expect(request.postDataJSON()).toMatchObject({
    reason: "Customer request",
    confirmFullRefund: true
  });
  expect(request.postDataJSON().idempotencyKey).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
  await expect(page.getByText("Full refund recorded; inventory was not restocked.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Refund full amount" })).toHaveCount(0);
  expect(orders[0].paymentStatus).toBe("refunded");
});

test("Cashier receipt displays the full committed receipt contract", async ({ page }) => {
  await authenticate(page, {
    paymentStatus: "paid",
    fulfillmentStatus: "completed",
    paymentMethod: "Cash"
  });
  await page.route("**/api/v1/orders/1013/receipt", async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        orderId: "1013",
        publicOrderNumber: "CH-0003",
        invoiceNumber: "ACC-SINV-00003",
        issuedAt: "2026-12-17T00:00:00Z",
        currency: "PHP",
        grossTotal: 179,
        vatAmount: 16,
        vatExemptAmount: 100,
        discountAmount: 20,
        discountType: "SENIOR",
        discountIdNumber: "SC-123456",
        discountIdVerified: true,
        netAmountPayable: 160,
        items: [{
          itemCode: "CH-001",
          itemName: "Crispy Chicken",
          quantity: 1,
          unitPrice: 160,
          lineTotal: 160
        }],
        totals: { subtotal: 144, tax: 16, total: 160 },
        tenders: [{ method: "Cash", amount: 160, cashTendered: 200 }],
        cashTendered: 200,
        change: 40,
        is_simulated: false
      }
    });
  });

  await page.getByRole("radio", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "View receipt" }).click();

  const receipt = page.getByRole("dialog");
  await expect(receipt).toContainText("Receipt ACC-SINV-00003");
  await expect(receipt).toContainText("Order #CH-0003");
  await expect(receipt).toContainText("Gross total");
  await expect(receipt).toContainText("₱179.00");
  await expect(receipt).toContainText("VAT exempt base");
  await expect(receipt).toContainText("SENIOR discount");
  await expect(receipt).toContainText("Discount ID");
  await expect(receipt).toContainText("SC-123456");
  await expect(receipt).toContainText("ID inspection");
  await expect(receipt).toContainText("Verified");
  await expect(receipt).toContainText("Amount paid");
  await expect(receipt).toContainText("Cash received");
  await expect(receipt).toContainText("₱200.00");
  await expect(receipt).toContainText("Change");
  await expect(receipt).toContainText("₱40.00");
});

test("uses the supplied Maya logo on the terminal printer housing", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: /Card · SIMULATED/ }).click();

  await expect(page.locator(".terminal-hardware-head img"))
    .toHaveAttribute("src", "/Maya.svg");
  await expect(page.locator(".terminal-hardware-head img"))
    .toHaveAttribute("alt", "Maya");
});

test("keeps cancelled orders read-only and blocks payment", async ({ page }) => {
  await authenticate(page, { fulfillmentStatus: "cancelled" });

  await page.getByRole("radio", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /#1013/ }).click();
  await expect(page.getByRole("heading", { name: "#1013" })).toBeVisible();
  await expect(page.locator(".ticket-line-controls")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove Crispy Chicken" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add Crispy Chicken to ticket" })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Charge/ })).toHaveCount(0);
  await expect(page.getByRole("radiogroup", { name: "Discount selection" })).toHaveCount(0);
  await expect(page.getByText("This order can no longer be edited or charged.")).toBeVisible();
});

test("expires a stale order after rejected payment and removes it from the active queue", async ({ page }) => {
  const orders = await authenticate(page);
  await page.route("**/api/v1/orders/pay", async (route) => {
    orders[0].fulfillmentStatus = "expired";
    await route.fulfill({
      status: 409,
      json: { error: { code: "STATE_CONFLICT", message: "This unpaid order has expired." } }
    });
  });

  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: "Cash Payment" }).click();
  await page.getByRole("button", { name: "Exact ₱179.00" }).click();
  await page.locator(".terminal-cash-actions .terminal-wallet__confirm").click();

  await expect(page.getByRole("button", { name: /#1013/ })).toHaveCount(0);
  await expect(page.getByText("Expired").first()).toBeVisible();
  await expect(page.getByText("This order can no longer be edited or charged.")).toBeVisible();
  await expect(page.locator(".payment-receipt")).toHaveCount(0);
});

test("renders cashier header utility pills at a consistent height", async ({ page }) => {
  await authenticate(page);
  const pills = page.locator(
    ".cashier-header-tools > .cashier-clock, .cashier-header-tools > .cashier-staff-badge, .cashier-header-tools > .cashier-signout"
  );
  await expect(pills).toHaveCount(3);
  const boxes = await pills.evaluateAll((elements) => elements.map((element) => {
    const { width, height } = element.getBoundingClientRect();
    return { width, height };
  }));
  expect(boxes.every((box) => box.width > 0)).toBe(true);
  expect(new Set(boxes.map((box) => box.height)).size).toBe(1);
});

test("keeps the catalog scrollable with the thin scrollbar", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 900 });
  await authenticate(page);
  const catalogBody = page.locator(".catalog-body");
  await expect(catalogBody).toHaveCSS("scrollbar-width", "thin");
  await expect(catalogBody).toHaveCSS("overflow-y", "auto");
});

test("switches the queue to order search and filters menu categories", async ({ page }) => {
  await authenticate(page);

  await page.getByRole("button", { name: "All" }).click();
  await page.getByPlaceholder("Search ticket or order type...").fill("1013");
  await expect(page.getByRole("button", { name: /#1013/ })).toBeVisible();
  await page.getByRole("button", { name: "New order" }).click();
  await page.getByRole("button", { name: "Drinks" }).click();
  await expect(page.getByRole("heading", { name: "Iced Tea" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Crispy Chicken" })).toHaveCount(0);
});

test("keeps the loaded menu visible while background polling is in flight", async ({ page }) => {
  await authenticate(page);
  let resolveRefreshStarted;
  const refreshStarted = new Promise((resolve) => { resolveRefreshStarted = resolve; });
  let refreshCount = 0;
  await page.route("**/api/v1/menu", async (route) => {
    refreshCount += 1;
    if (refreshCount === 1) {
      resolveRefreshStarted();
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
    await route.fulfill({ status: 200, json: menuPayload });
  });

  await refreshStarted;
  await expect(page.getByRole("heading", { name: "Crispy Chicken" })).toBeVisible();
  await expect(page.locator(".catalog-loading")).toHaveCount(0);
});

test("uses a single-pane menu and ticket flow on narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(page);
  await page.getByRole("button", { name: "New order" }).click();

  await expect(page.getByRole("heading", { name: "Products" })).toBeVisible();
  await expect(page.locator(".order-list-panel")).toBeHidden();
  await page.getByRole("button", { name: "Add Crispy Chicken to ticket" }).click();
  await page.getByRole("button", { name: "Review ticket" }).click();
  await expect(page.getByRole("heading", { name: "Current Order" })).toBeVisible();
  await expect(page.locator(".product-catalog-panel")).toBeHidden();
});

test("keeps all three work panels in the tablet viewport", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 900 });
  await authenticate(page);

  const layout = await page.locator(".cashier-layout").boundingBox();
  const panels = page.locator(".order-list-panel, .product-catalog-panel, .order-details-panel");
  await expect(panels).toHaveCount(3);
  for (const panel of await panels.all()) {
    const box = await panel.boundingBox();
    expect(box?.width).toBeGreaterThan(180);
    expect(box?.height).toBeGreaterThan(500);
    expect(box?.x).toBeGreaterThanOrEqual(layout?.x || 0);
    expect(box?.x + box.width).toBeLessThanOrEqual((layout?.x || 0) + (layout?.width || 0) + 1);
  }
});

test("keeps the demo card independently draggable after returning to payment methods", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: /Card · SIMULATED/ }).click();
  await expect(page.locator(".payment-terminal__screen")).toHaveClass(/screen-power-on/);
  await waitForStableBoxes(page, [
    ".terminal-display-housing",
    ".payment-terminal__screen",
    ".mock-payment-card"
  ]);

  const card = page.locator(".mock-payment-card");
  await expect(card).toBeEnabled();
  const initial = await card.boundingBox();
  const terminal = await page.locator(".payment-terminal").boundingBox();
  if (!initial) throw new Error("Demo card was not positioned in the viewport.");
  if (!terminal) throw new Error("Terminal was not positioned in the viewport.");
  expect(initial.x + initial.width).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
  expect(initial.x - (terminal.x + terminal.width)).toBeGreaterThan(15);
  expect(initial.width).toBeGreaterThan(15 * 16);
  expect(initial.width).toBeLessThanOrEqual(16 * 16);
  const housing = await page.locator(".terminal-display-housing").boundingBox();
  const screen = await page.locator(".payment-terminal__screen").boundingBox();
  const navigation = await page.locator(".terminal-navigation").boundingBox();
  if (!housing || !screen || !navigation) throw new Error("Terminal screen housing was not rendered.");
  await expect(page.locator(".terminal-card-faceplate")).toBeAttached();
  const sectionLayers = await page.evaluate(() => ({
    upper: getComputedStyle(document.querySelector(".terminal-printer-housing")).zIndex,
    stripe: getComputedStyle(document.querySelector(".payment-terminal__reader")).zIndex,
    lower: getComputedStyle(document.querySelector(".terminal-display-housing")).zIndex,
    demoCard: getComputedStyle(document.querySelector(".mock-payment-card")).zIndex,
    faceplate: getComputedStyle(document.querySelector(".terminal-card-faceplate")).zIndex
  }));
  expect(sectionLayers).toEqual({
    upper: "2",
    stripe: "1",
    lower: "7",
    demoCard: "6",
    faceplate: "1"
  });
  expect(Number(sectionLayers.lower)).toBeGreaterThan(Math.max(
    Number(sectionLayers.stripe),
    Number(sectionLayers.faceplate),
    Number(sectionLayers.upper),
    Number(sectionLayers.demoCard)
  ));
  const readerBox = await page.locator(".payment-terminal__reader").boundingBox();
  expect(readerBox?.height).toBeGreaterThan(22);
  const horizontalInset = screen.x - housing.x;
  const topInset = screen.y - housing.y;
  const bottomInset = housing.y + housing.height - (screen.y + screen.height);
  expect(horizontalInset).toBeGreaterThan(0);
  expect(horizontalInset).toBeLessThan(8);
  expect(topInset).toBeGreaterThan(0);
  expect(topInset).toBeLessThan(8);
  const rightInset = housing.x + housing.width - (screen.x + screen.width);
  expect(rightInset).toBeGreaterThan(0);
  expect(rightInset).toBeLessThan(8);
  expect(Math.abs(bottomInset - topInset)).toBeLessThan(2);
  expect(navigation.y + navigation.height).toBeLessThan(housing.y + housing.height);
  await expect(page.locator(".terminal-card-faceplate > span").first()).toBeVisible();
  await expect(page.locator(".terminal-card-faceplate__lower-lip")).toHaveCount(0);
  const summary = await page.locator(".terminal-order-summary").boundingBox();
  const badge = await page.locator(".terminal-payment-badge").boundingBox();
  if (!summary || !badge) throw new Error("Terminal payment status was not rendered.");
  expect(badge.x).toBeGreaterThanOrEqual(summary.x);
  expect(badge.x + badge.width).toBeLessThanOrEqual(summary.x + summary.width);
  const badgeStyles = await page.locator(".terminal-payment-badge").evaluate((element) => {
    const styles = getComputedStyle(element);
    return {
      whiteSpace: styles.whiteSpace,
      fontSize: styles.fontSize,
      width: element.clientWidth,
      height: element.clientHeight,
      contentFits: element.scrollWidth <= element.clientWidth
    };
  });
  expect(badgeStyles.whiteSpace).toBe("nowrap");
  expect(badgeStyles.width).toBeGreaterThan(45);
  expect(badgeStyles.width).toBeLessThan(90);
  expect(badgeStyles.height).toBeLessThan(24);
  expect(badgeStyles.contentFits).toBe(true);
  await expect(page.locator(".terminal-order-summary")).toContainText("VAT ₱19.18");
  await expect(page.locator(".terminal-order-summary")).toContainText("Discount (none) · ₱0.00");

  const dragCard = async (start) => {
    const center = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await page.mouse.move(center.x + 64, center.y + 8, { steps: 8 });
    await expect(card).toHaveClass(/is-dragging/);
    await expect.poll(() => page.locator(".payment-terminal__reader").evaluate((element) =>
      getComputedStyle(element).zIndex
    )).toBe("1");
    const moved = await card.boundingBox();
    await page.mouse.up();
    return moved;
  };

  const moved = await dragCard(initial);
  expect(Math.abs((moved?.x || 0) - initial.x)).toBeGreaterThan(40);
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(page.getByRole("heading", { name: "Choose payment method" })).toBeVisible();
  await page.getByRole("button", { name: /Card · SIMULATED/ }).click();
  await expect(card).toBeEnabled();
  await waitForStableBoxes(page, [
    ".terminal-display-housing",
    ".payment-terminal__screen",
    ".mock-payment-card"
  ]);
  const reset = await card.boundingBox();
  if (!reset) throw new Error("Demo card did not return after selecting card payment again.");

  const movedAgain = await dragCard(reset);
  expect(Math.abs((movedAgain?.x || 0) - reset.x)).toBeGreaterThan(40);
});

test("swipes the demo card through the reader without covering the terminal display", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await expect(page.locator(".payment-terminal__body")).toBeVisible();
  await page.getByRole("button", { name: /Card · SIMULATED/ }).click();
  await expect(page.locator(".mock-payment-card")).toBeVisible();
  await expect(page.locator(".payment-terminal__reader")).toBeVisible();
  const upperHousing = page.locator(".terminal-printer-housing");
  const lowerHousing = page.locator(".terminal-display-housing");
  const upperBefore = await upperHousing.boundingBox();
  const lowerBefore = await lowerHousing.boundingBox();
  const card = page.locator(".mock-payment-card");
  const cardBeforeTerminalDrag = await card.boundingBox();
  const handle = await page.getByRole("button", { name: "Drag terminal" }).boundingBox();
  if (!upperBefore || !lowerBefore || !handle || !cardBeforeTerminalDrag) throw new Error("Terminal drag targets were not rendered.");
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 - 72, handle.y + handle.height / 2 + 42, { steps: 8 });
  await page.mouse.up();
  const upperAfter = await upperHousing.boundingBox();
  const lowerAfter = await lowerHousing.boundingBox();
  expect(upperAfter?.x).toBeLessThan(upperBefore.x - 45);
  expect(upperAfter?.y).toBeGreaterThan(upperBefore.y + 20);
  expect(lowerAfter?.x).toBeLessThan(lowerBefore.x - 45);
  expect(lowerAfter?.y).toBeGreaterThan(lowerBefore.y + 20);
  const cardAfterTerminalDrag = await card.boundingBox();
  expect(Math.abs((cardAfterTerminalDrag?.x || 0) - cardBeforeTerminalDrag.x)).toBeLessThan(10);
  expect(Math.abs((cardAfterTerminalDrag?.y || 0) - cardBeforeTerminalDrag.y)).toBeLessThan(10);
  await expect(page.locator(".payment-terminal__screen")).toHaveClass(/screen-power-on/);
  await expect(page.locator(".terminal-screen-content")).toHaveCSS("opacity", "1");
  await expect(page.locator(".terminal-printer-paper")).toHaveCount(0);
  await expect(page.getByText("RECEIPT PRINTER")).toHaveCount(0);
  await expect(page.getByText("SWIPE CARD")).toHaveCount(0);
  const cardBefore = await card.boundingBox();
  const reader = await page.locator(".payment-terminal__reader").boundingBox();
  if (!cardBefore || !reader) throw new Error("Demo card or magnetic slot was not rendered.");

  const cardCenter = { x: cardBefore.x + cardBefore.width / 2, y: cardBefore.y + cardBefore.height / 2 };
  const slotEntry = {
    x: reader.x + reader.width + cardBefore.width / 2 - 4,
    y: reader.y + reader.height / 2
  };
  await page.mouse.move(cardCenter.x, cardCenter.y);
  await page.mouse.down();
  await page.mouse.move(slotEntry.x, slotEntry.y, { steps: 20 });
  await expect(card).toHaveClass(/is-dragging/);
  const cardInTrack = await card.boundingBox();
  if (!cardInTrack) throw new Error("Card track was not rendered.");
  const stripe = await page.locator(".payment-terminal__reader").boundingBox();
  const stripeContainer = await page.locator(".payment-terminal").boundingBox();
  if (!stripe || !stripeContainer) throw new Error("Magnetic stripe was not rendered.");
  expect(stripe.height).toBeGreaterThan(16);
  expect(stripe.width).toBeLessThan(stripeContainer.width);
  expect(stripe.y + stripe.height / 2 - (cardInTrack.y + cardInTrack.height / 2)).toBeGreaterThan(10);
  await expect(page.locator(".terminal-instruction")).toHaveCount(0);
  await page.mouse.move(slotEntry.x - 180, slotEntry.y, { steps: 18 });
  const cardAcrossScreen = await card.boundingBox();
  const screenAfterSwipe = await page.locator(".payment-terminal__screen").boundingBox();
  const upperAfterSwipe = await page.locator(".terminal-printer-housing").boundingBox();
  if (!cardAcrossScreen || !screenAfterSwipe) throw new Error("Swipe geometry was not available.");
  if (!upperAfterSwipe) throw new Error("Upper terminal section was not rendered.");
  expect(Math.abs(cardAcrossScreen.x - cardInTrack.x)).toBeGreaterThan(100);
  expect(Math.abs(cardAcrossScreen.y - cardInTrack.y)).toBeLessThan(2);
  const hitTest = async (targetRect, targetSelector) => {
    const overlapLeft = Math.max(cardAcrossScreen.x, targetRect.x);
    const overlapRight = Math.min(cardAcrossScreen.x + cardAcrossScreen.width, targetRect.x + targetRect.width);
    const overlapTop = Math.max(cardAcrossScreen.y, targetRect.y);
    const overlapBottom = Math.min(cardAcrossScreen.y + cardAcrossScreen.height, targetRect.y + targetRect.height);
    if (overlapRight <= overlapLeft || overlapBottom <= overlapTop) return null;
    return page.evaluate(({ x, y, targetSelector }) => {
      if (targetSelector === ".terminal-card-faceplate__lower-lip") {
        document.querySelector(targetSelector).style.pointerEvents = "auto";
      }
      if (targetSelector === ".terminal-display-housing") {
        document.querySelector(targetSelector).style.pointerEvents = "auto";
      }
      const top = document.elementFromPoint(x, y);
      return {
        topClass: typeof top?.className === "string" ? top.className : "",
        targetIsPresent: Boolean(top?.closest(targetSelector))
      };
    }, {
      x: (overlapLeft + overlapRight) / 2,
      y: (overlapTop + overlapBottom) / 2,
      targetSelector
    });
  };
  const cardOverStripe = await hitTest(stripe, ".mock-payment-card");
  const cardOverHead = await hitTest(upperAfterSwipe, ".mock-payment-card");
  const lowerHousingTarget = await page.locator(".terminal-display-housing").boundingBox();
  if (!lowerHousingTarget) throw new Error("Lower terminal housing was not rendered.");
  const housingOverCard = await hitTest(lowerHousingTarget, ".terminal-display-housing");
  console.log("Swipe and lower housing:", JSON.stringify({ cardAcrossScreen, lowerHousingTarget, housingOverCard }));
  expect(cardOverStripe?.targetIsPresent).toBe(true);
  expect(cardOverHead?.targetIsPresent).toBe(true);
  expect(housingOverCard?.targetIsPresent).toBe(true);
  expect(screenAfterSwipe.y).toBeGreaterThan(stripe.y);
  await page.mouse.up();
  await expect(page.locator(".terminal-instruction")).toBeVisible();
});

test("keeps the payment terminal open when a pending Card attempt cannot be cancelled", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: /Card · SIMULATED/ }).click();
  await expect(page.locator(".mock-payment-card")).toBeVisible();

  await page.route("**/api/v1/orders/1013/payment-attempts/*/cancel", (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: "TEMPORARY_UNAVAILABLE", message: "Cancellation is temporarily unavailable." } }
    })
  );
  const cancelResponse = page.waitForResponse((response) =>
    response.url().includes("/api/v1/orders/1013/payment-attempts/") &&
    response.url().endsWith("/cancel")
  );
  await page.getByRole("button", { name: "Exit terminal" }).click();
  expect((await cancelResponse).status()).toBe(503);
  await expect(page.locator(".mock-payment-card")).toBeVisible();
  await expect(page.locator(".payment-overlay.is-open")).toBeVisible();
});

test("shows QRPH visual branding and a Cashier-hosted URL for the simulated wallet attempt", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: /E-Wallet · SIMULATED/ }).click();

  await expect(page.locator(".terminal-wallet__qr svg")).toBeVisible();
  await expect(page.locator(".terminal-wallet__brand img"))
    .toHaveAttribute("src", "/qrph.png");
  await expect(page.getByText("SIMULATED DEMO", { exact: true })).toBeVisible();
  await expect(page.locator(".terminal-wallet__brand").getByText("Crispy Haven")).toBeVisible();
  const contentOrder = await page.locator(".terminal-wallet").evaluate((wallet) =>
    Array.from(wallet.children, (child) => child.className)
  );
  expect(contentOrder.indexOf("terminal-wallet__brand"))
    .toBeLessThan(contentOrder.indexOf("terminal-wallet__qr-frame"));
  expect(contentOrder.indexOf("terminal-wallet__qr-frame"))
    .toBeLessThan(contentOrder.indexOf("terminal-wallet__amount"));
  expect(contentOrder.indexOf("terminal-wallet__amount"))
    .toBeLessThan(contentOrder.indexOf("terminal-wallet__cancel"));
  const screenBackground = await page.locator(".terminal-screen-body").evaluate((element) =>
    getComputedStyle(element).backgroundColor
  );
  await expect(page.locator(".terminal-wallet__qr-frame"))
    .toHaveCSS("background-color", screenBackground);
  await expect(page.locator(".terminal-wallet__qr-frame")).toHaveCSS("border-top-width", "1px");
  await expect(page.getByRole("button", { name: "Cancel payment" })).toBeVisible();
  const qrUrl = await page.locator(".terminal-wallet__qr").getAttribute("data-qr-url");
  const demoUrl = new URL(qrUrl);
  expect(demoUrl.pathname).toMatch(/^\/pay\/PA-1013-\d+$/);
  expect(demoUrl.search).toBe("");
  expect(demoUrl.hash).toMatch(/^#capability=[a-f0-9]{64}$/);
  expect(demoUrl.origin).toBe("http://cashier-demo.test:58185");
  await expect(page.getByText(/QRPH is visual branding only/)).toBeVisible();
});

test("requires modal confirmation before cancelling a wallet attempt from the button or terminal Back", async ({ page }) => {
  const cancelRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("/payment-attempts/") && request.url().endsWith("/cancel")) {
      cancelRequests.push(request.url());
    }
  });
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: /E-Wallet · SIMULATED/ }).click();
  await expect(page.locator(".terminal-wallet__qr svg")).toBeVisible();

  const dialog = page.getByRole("dialog", { name: "Cancel simulated E-Wallet payment?" });
  await page.getByRole("button", { name: "Cancel payment" }).click();
  await expect(dialog).toBeVisible();
  expect(cancelRequests).toHaveLength(0);
  await dialog.getByRole("button", { name: "Keep payment" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".terminal-wallet__qr svg")).toBeVisible();

  await page.getByRole("button", { name: "Previous" }).click();
  await expect(dialog).toBeVisible();
  expect(cancelRequests).toHaveLength(0);
  await dialog.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(page.getByRole("button", { name: "Cash Payment" })).toBeVisible();
  expect(cancelRequests).toHaveLength(1);
});

test("Cashier observes the persisted E-Wallet phone result through attempt polling", async ({ page }) => {
  const orders = await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: /E-Wallet · SIMULATED/ }).click();
  await expect(page.locator(".terminal-wallet__qr svg")).toBeVisible();

  const qrUrl = new URL(await page.locator(".terminal-wallet__qr").getAttribute("data-qr-url"));
  const capability = new URLSearchParams(qrUrl.hash.slice(1)).get("capability");
  const attemptId = qrUrl.pathname.split("/").at(-1);
  const phoneResult = await page.evaluate(async ({ attemptId, capability }) => {
    const response = await fetch(`/api/v1/demo/payment-attempts/${attemptId}/result`, {
      method: "POST",
      headers: { Authorization: `EWalletCapability ${capability}`, "Content-Type": "application/json" },
      body: "{}"
    });
    return { status: response.status, body: await response.json() };
  }, { attemptId, capability });

  expect(phoneResult.status).toBe(200);
  expect(phoneResult.body.state).toBe("SUCCEEDED");
  await expect(page.locator(".payment-receipt"))
    .toContainText("Demo outcome recorded; no provider settlement.", { timeout: 12_000 });
  expect(orders[0].paymentStatus).toBe("paid");
});

test("collects cash tender in the terminal and records a cash payment", async ({ page }) => {
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: "Cash Payment" }).click();
  const cashFlow = page.locator(".terminal-cash-received output number-flow-react");
  await expect(cashFlow).toHaveCount(1);
  const initialCashFlow = await cashFlow.getAttribute("data");
  await page.getByRole("button", { name: "Digit 1" }).click();
  await page.getByRole("button", { name: "Digit 7" }).click();
  await page.getByRole("button", { name: "Digit 9" }).click();
  await expect.poll(() => cashFlow.getAttribute("data")).not.toBe(initialCashFlow);
  await page.getByRole("button", { name: "Clear amount" }).click();
  await page.getByRole("button", { name: "Exact ₱179.00" }).click();
  const paymentRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/orders/pay") && request.method() === "POST"
  );
  await page.locator(".terminal-cash-actions .terminal-wallet__confirm").click();

  expect((await paymentRequest).postDataJSON()).toMatchObject({ payment_type: "Cash", cash_tendered: 179 });
  const receipt = page.locator(".payment-receipt");
  await expect(receipt).toBeVisible({ timeout: 15_000 });
  await expect(receipt).toHaveClass(/payment-receipt--printing/);
  const mouth = page.locator(".terminal-printer-mouth");
  const paper = page.locator(".payment-receipt .receipt-paper");
  const housing = page.locator(".terminal-printer-housing");
  const mouthBefore = await mouth.boundingBox();
  const paperBefore = await paper.boundingBox();
  const housingBefore = await housing.boundingBox();
  if (!mouthBefore || !paperBefore || !housingBefore) throw new Error("Receipt paper or printer mouth was not positioned.");
  expect(Math.abs(paperBefore.width - mouthBefore.width)).toBeLessThan(2);
  expect(mouthBefore.width / housingBefore.width).toBeGreaterThan(0.84);
  expect(Math.abs(paperBefore.y + paperBefore.height - (mouthBefore.y + mouthBefore.height / 2))).toBeLessThan(3);
  const paperLayout = await paper.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth
  }));
  expect(paperLayout.scrollWidth).toBeLessThanOrEqual(paperLayout.clientWidth + 1);

  const handle = await page.getByRole("button", { name: "Drag terminal" }).boundingBox();
  if (!handle) throw new Error("Terminal drag handle was not rendered.");
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 35, handle.y + handle.height / 2 - 20, { steps: 6 });
  await page.mouse.up();
  const mouthAfter = await mouth.boundingBox();
  const paperAfter = await paper.boundingBox();
  if (!mouthAfter || !paperAfter) throw new Error("Receipt position after terminal movement was not available.");
  expect(Math.abs((mouthAfter.x - mouthBefore.x) - (paperAfter.x - paperBefore.x))).toBeLessThan(2);
  expect(Math.abs((mouthAfter.y - mouthBefore.y) - (paperAfter.y - paperBefore.y))).toBeLessThan(2);

  await expect(page.getByText("Receipt ready")).toBeVisible({ timeout: 15_000 });
  const readyReceipt = await receipt.boundingBox();
  const stage = await page.locator(".payment-overlay__stage").boundingBox();
  if (!readyReceipt || !stage) throw new Error("Receipt did not reach the inspection stage.");
  await expect.poll(async () => {
    const settledReceipt = await receipt.boundingBox();
    if (!settledReceipt) return Infinity;
    return Math.max(
      Math.abs((settledReceipt.x + settledReceipt.width / 2) - (stage.x + stage.width / 2)),
      Math.abs((settledReceipt.y + settledReceipt.height / 2) - (stage.y + stage.height / 2))
    );
  }, { timeout: 5_000 }).toBeLessThan(3);
  const settledReceipt = await receipt.boundingBox();
  if (!settledReceipt) throw new Error("Receipt did not settle into the inspection stage.");

  const receiptCenter = { x: settledReceipt.x + settledReceipt.width / 2, y: settledReceipt.y + settledReceipt.height / 2 };
  await page.mouse.move(receiptCenter.x, receiptCenter.y);
  await page.mouse.down();
  await page.mouse.move(receiptCenter.x + 45, receiptCenter.y - 20, { steps: 5 });
  await page.mouse.up();
  const inspectedReceipt = await receipt.boundingBox();
  expect(Math.abs((inspectedReceipt?.x || 0) - settledReceipt.x)).toBeGreaterThan(20);

  await page.locator(".payment-overlay__backdrop").click({ position: { x: 8, y: 8 } });
  await expect(receipt).toHaveCount(0, { timeout: 2_000 });
});

test("records a successful card swipe before printing its receipt", async ({ page }) => {
  test.setTimeout(25_000);
  await authenticate(page);
  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: /Card · SIMULATED/ }).click();

  await expect(page.locator(".terminal-order-amount")).toBeVisible();
  await expect(page.locator(".mock-payment-card")).toBeVisible();
  await page.evaluate(() => {
    document.addEventListener("animationstart", (event) => {
      if (event.animationName !== "receiptPrintFromMouth") return;
      event.target.getAnimations()
        .find((animation) => animation.animationName === "receiptPrintFromMouth")
        ?.pause();
    }, true);
  });
  const card = page.locator(".mock-payment-card");
  const cardRect = await card.boundingBox();
  const reader = await page.locator(".payment-terminal__reader").boundingBox();
  if (!cardRect || !reader) throw new Error("Card swipe targets were not positioned.");
  const slotEntry = {
    x: reader.x + reader.width + cardRect.width / 2 - 4,
    y: reader.y + reader.height / 2
  };
  await page.mouse.move(cardRect.x + cardRect.width / 2, cardRect.y + cardRect.height / 2);
  await page.mouse.down();
  await page.mouse.move(slotEntry.x, slotEntry.y, { steps: 20 });
  await page.mouse.move(slotEntry.x - reader.width - cardRect.width - 30, slotEntry.y, { steps: 3 });
  const cardAtExit = await card.boundingBox();
  expect(cardAtExit?.x).toBeLessThan(cardRect.x - 100);

  const paymentRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/orders/1013/payment-attempts/PA-1013-1/simulate-card")
      && request.method() === "POST"
  );
  await page.mouse.up();
  await expect(page.locator(".terminal-progress--processing")).toBeVisible({ timeout: 5_000 });

  expect((await paymentRequest).postDataJSON()).toEqual({});
  const printStarted = page.locator(".payment-receipt--printing .receipt-paper--printing");
  await expect(printStarted).toBeVisible({ timeout: 15_000 });
  const printGeometry = await page.evaluate(() => {
    const paper = document.querySelector(".payment-receipt--printing .receipt-paper--printing");
    const mouth = document.querySelector(".terminal-printer-mouth");
    const animation = paper?.getAnimations().find((item) =>
      item.animationName === "receiptPrintFromMouth"
    );
    if (!paper || !mouth || !animation) return null;
    animation.pause();
    return {
      clipPath: getComputedStyle(paper).clipPath,
      paper: paper.getBoundingClientRect().toJSON(),
      mouth: mouth.getBoundingClientRect().toJSON()
    };
  });
  if (!printGeometry) throw new Error("Receipt print animation did not start.");
  const topClip = Number.parseFloat(printGeometry.clipPath.match(/inset\(([\d.]+)%/)?.[1] || "0");
  expect(topClip).toBeGreaterThan(80);
  expect(Math.abs(printGeometry.paper.bottom - printGeometry.mouth.top)).toBeLessThan(3);
  await page.evaluate(() => {
    document.querySelector(".payment-receipt--printing .receipt-paper--printing")
      ?.getAnimations().find((item) => item.animationName === "receiptPrintFromMouth")?.play();
  });
  await expect(page.locator(".payment-receipt")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Receipt ready")).toBeVisible({ timeout: 15_000 });
  const printedReceipt = page.locator(".payment-receipt .receipt-paper");
  await expect(printedReceipt).toContainText("VAT amount");
  await expect(printedReceipt).toContainText("Discount");
  const printedReceiptData = await printedReceipt.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    text: element.innerText
  }));
  await page.locator(".payment-overlay__backdrop").click({ position: { x: 12, y: 12 } });
  await expect(page.locator(".payment-terminal__screen")).toHaveClass(/screen-power-off/);
  expect(await page.locator(".payment-overlay").getAttribute("class")).not.toMatch(/is-closing/);
  await expect(page.locator(".payment-overlay")).toHaveClass(/is-closing/, { timeout: 2_000 });
  await expect(page.locator(".payment-overlay")).toHaveCount(0, { timeout: 4_000 });
  await expect(page.getByRole("button", { name: "View receipt" })).toBeVisible();
  await page.getByRole("button", { name: "View receipt" }).click();
  const orderReceipt = page.locator(".receipt-dialog .receipt-paper");
  await expect(orderReceipt).toBeVisible();
  const orderReceiptData = await orderReceipt.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    text: element.innerText.replace("Drag to inspect", "").trim()
  }));
  expect(Math.abs(orderReceiptData.width - printedReceiptData.width)).toBeLessThan(2);
  expect(orderReceiptData.text).toBe(printedReceiptData.text.trim());
});

test("does not treat a cancelled payment response as a successful charge", async ({ page }) => {
  const orders = await authenticate(page);
  await page.route("**/api/v1/orders/pay", async (route) => {
    orders[0].fulfillmentStatus = "cancelled";
    await route.fulfill({
      status: 200,
      json: { payment_status: "CANCELLED", message: "Order cancelled." }
    });
  });

  await page.getByRole("button", { name: /#1013/ }).click();
  await page.getByRole("button", { name: "Charge ₱179.00" }).click();
  await page.getByRole("button", { name: "Cash Payment" }).click();
  await page.getByRole("button", { name: "Exact ₱179.00" }).click();
  await page.locator(".terminal-cash-actions .terminal-wallet__confirm").click();

  await expect(page.getByText("This order can no longer be edited or charged.")).toBeVisible();
  await expect(page.locator(".payment-receipt")).toHaveCount(0);
});

test("phone demo submits only its attempt capability and displays the server-confirmed result", async ({ page }) => {
  const capability = "b".repeat(64);
  let submittedAuthorization = "";
  let statusAuthorization = "";
  await page.route("**/api/v1/demo/payment-attempts/PA-PHONE-001/status", async (route) => {
    statusAuthorization = route.request().headers().authorization;
    await route.fulfill({
      status: 200,
      json: { attemptId: "PA-PHONE-001", state: "PENDING" }
    });
  });
  await page.route("**/api/v1/demo/payment-attempts/PA-PHONE-001/result", async (route) => {
    submittedAuthorization = route.request().headers().authorization;
    await route.fulfill({
      status: 200,
      json: { attemptId: "PA-PHONE-001", state: "SUCCEEDED", is_simulated: true }
    });
  });
  await page.goto(`/pay/PA-PHONE-001#capability=${capability}`);

  await expect(page.getByRole("heading", { name: "Payment session" })).toBeVisible();
  await expect(page.getByText(/Cashier-hosted payment attempt/)).toBeVisible();
  await expect(page.getByText(/QRPH is visual branding/)).toBeVisible();
  await page.getByRole("button", { name: "Simulate payment" }).click();
  await expect(page.getByRole("heading", { name: "Demo payment successful" })).toBeVisible();
  expect(statusAuthorization).toBe(`EWalletCapability ${capability}`);
  expect(submittedAuthorization).toBe(`EWalletCapability ${capability}`);
  await expect(page.getByText(/No provider was contacted/)).toBeVisible();
});

test("phone demo failure explicitly leaves the order unpaid", async ({ page }) => {
  await page.route("**/api/v1/demo/payment-attempts/PA-PHONE-002/status", async (route) => {
    await route.fulfill({
      status: 200,
      json: { attemptId: "PA-PHONE-002", state: "PENDING" }
    });
  });
  await page.route("**/api/v1/demo/payment-attempts/PA-PHONE-002/result", async (route) => {
    await route.fulfill({
      status: 200,
      json: { attemptId: "PA-PHONE-002", state: "FAILED", is_simulated: true }
    });
  });
  await page.goto(`/pay/PA-PHONE-002#capability=${"c".repeat(64)}`);

  await page.getByRole("button", { name: "Simulate payment" }).click();
  await expect(page.getByRole("heading", { name: "Demo payment failed" })).toBeVisible();
  await expect(page.getByText("The simulated payment was declined. The order remains unpaid.")).toBeVisible();
});

test("public E-Wallet links show when payment is already recorded or expired", async ({ page }) => {
  const cases = [
    { attemptId: "PA-PHONE-PAID", state: "ORDER_PAYMENT_RECORDED", heading: "Order payment recorded" },
    { attemptId: "PA-PHONE-EXPIRED", state: "EXPIRED", heading: "QR payment expired" }
  ];
  for (const testCase of cases) {
    await page.route(`**/api/v1/demo/payment-attempts/${testCase.attemptId}/status`, async (route) => {
      await route.fulfill({
        status: 200,
        json: { attemptId: testCase.attemptId, state: testCase.state }
      });
    });
    await page.goto(`/pay/${testCase.attemptId}#capability=${"d".repeat(64)}`);
    await expect(page.getByRole("heading", { name: testCase.heading })).toBeVisible();
    await expect(page.getByRole("button", { name: "Simulate payment" })).toHaveCount(0);
    await expect(page.getByText(/This payment link can no longer be used|has expired/)).toBeVisible();
  }
});

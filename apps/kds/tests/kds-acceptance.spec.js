import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const INCOMPLETE_MESSAGE = "Cannot mark order READY. Complete all item checklists first.";
const ORDER_ID = "KDS-ACCEPTANCE-1";

function makeOrder(orderId, displayOrderNumber, status, checklistComplete) {
  return {
    orderId,
    publicOrderNumber: `opaque-${orderId}`,
    displayOrderNumber,
    status,
    createdAt: new Date().toISOString(),
    orderType: "take-out",
    items: [{
      itemCode: "Loyal Item",
      itemName: "Loyal Item",
      quantity: 1,
      checklists: [{
        id: `check-${orderId}`,
        taskLabel: "Cook through",
        isRequired: true,
        isComplete: checklistComplete,
      }],
    }],
  };
}

async function recordEnvironment(testInfo, browser, inputMethod) {
  const report = {
    browser: testInfo.project.use.browserName || "chromium",
    browserVersion: browser.version(),
    deviceModel: testInfo.project.name.includes("pixel-7")
      ? "Google Pixel 7 (Playwright emulation)"
      : "Desktop Chrome profile (Playwright emulation)",
    operatingSystem: `${os.type()} ${os.release()} (${os.version()})`,
    inputMethod: inputMethod === "touch" ? "touch (emulated)" : "mouse",
    viewport: testInfo.project.use.viewport,
    physicalDevice: false,
  };
  const reportPath = testInfo.outputPath("interaction-environment.json");
  mkdirSync(path.dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await testInfo.attach("interaction-environment.json", {
    path: reportPath,
    contentType: "application/json",
  });
}

async function mockKitchenApi(page, initialOrders, options = {}) {
  const state = {
    orders: initialOrders.map((order) => ({ ...order })),
    checklistUpdates: [],
    fulfillmentUpdates: [],
    rejectionRequests: [],
    rejectReady: options.rejectReady || false,
  };

  await page.route("**/api/v1/auth/login", (route) => route.fulfill({
    json: {
      token: "kds-browser-test-token",
      user: { username: "test-kitchen", role: "kitchen_staff" },
    },
  }));
  await page.route("**/api/v1/kitchen/queue", (route) => route.fulfill({
    json: { orders: state.orders },
  }));
  await page.route("**/api/v1/orders/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST" && url.pathname.endsWith("/reject")) {
      const body = route.request().postDataJSON();
      state.rejectionRequests.push(body);
      state.orders = state.orders.filter((order) => order.orderId !== url.pathname.split("/").at(-2));
      await route.fulfill({
        json: {
          orderId: url.pathname.split("/").at(-2),
          status: "Rejected",
          updatedAt: new Date().toISOString(),
        },
      });
      return;
    }

    if (route.request().method() !== "PATCH") {
      await route.continue();
      return;
    }

    const body = route.request().postDataJSON();
    if (url.pathname.includes("/checklists/")) {
      state.checklistUpdates.push(body);
      for (const order of state.orders) {
        for (const item of order.items || []) {
          for (const checklist of item.checklists || []) {
            if (url.pathname.endsWith(`/${checklist.id}`)) {
              checklist.isComplete = body.isComplete;
            }
          }
        }
      }
      await route.fulfill({ json: { checklist: { isComplete: body.isComplete } } });
      return;
    }

    state.fulfillmentUpdates.push(body);
    if (state.rejectReady && body.fulfillmentStatus === "ready") {
      state.orders = state.orders.map((order) =>
        order.orderId === ORDER_ID ? { ...order, status: "Ready" } : order
      );
      await route.fulfill({
        status: 409,
        json: { error: { message: "Order status changed by another user." } },
      });
      return;
    }
    await route.fulfill({ json: { order: { fulfillmentStatus: body.fulfillmentStatus } } });
  });

  return state;
}

async function signIn(page) {
  await page.goto("/");
  await page.getByLabel("Username").fill("test-kitchen");
  await page.getByLabel("Password").fill("not-a-real-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator(".kds-board")).toBeVisible();
}

async function dragWithTouch(page, start, end) {
  const session = await page.context().newCDPSession(page);
  const point = (x, y) => ({
    x: Math.round(x),
    y: Math.round(y),
    id: 1,
    radiusX: 4,
    radiusY: 4,
    force: 1,
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [point(start.x, start.y)],
  });
  await page.waitForTimeout(300);
  for (let step = 1; step <= 8; step += 1) {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [point(
        start.x + ((end.x - start.x) * step) / 8,
        start.y + ((end.y - start.y) * step) / 8,
      )],
    });
    await page.waitForTimeout(20);
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
  await page.waitForTimeout(100);
}

async function dragFromSurface(page, card, target, pointIndex, inputMethod) {
  const cardBox = await card.boundingBox();
  const targetBox = await target.boundingBox();
  expect(cardBox).not.toBeNull();
  expect(targetBox).not.toBeNull();
  const starts = [
    { x: cardBox.x + cardBox.width * 0.5, y: cardBox.y + 20 },
    { x: cardBox.x + 20, y: cardBox.y + cardBox.height * 0.45 },
    { x: cardBox.x + cardBox.width - 20, y: cardBox.y + 30 },
  ];
  const start = starts[pointIndex];
  const end = {
    x: targetBox.x + targetBox.width * 0.5,
    y: targetBox.y + targetBox.height * 0.45,
  };

  if (inputMethod === "touch") {
    await dragWithTouch(page, start, end);
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 8, start.y + 8, { steps: 2 });
    await page.mouse.move(end.x, end.y, { steps: 12 });
    await page.mouse.up();
  }
}

test("Kitchen rejection sends a reason and idempotency key only for Received orders", async ({ page }) => {
  const state = await mockKitchenApi(page, [
    makeOrder("KDS-REJECT-1", "00010", "Awaiting Kitchen", true),
    makeOrder("KDS-PREPARING", "00011", "Preparing", true),
  ]);
  await signIn(page);

  const receivedCard = page.locator(".kds-card").filter({ hasText: "#00010" });
  const preparingCard = page.locator(".kds-card").filter({ hasText: "#00011" });
  await expect(receivedCard.getByRole("button", { name: "Reject" })).toBeVisible();
  await expect(preparingCard.getByRole("button", { name: "Reject" })).toHaveCount(0);
  await receivedCard.getByRole("button", { name: "Reject" }).click();

  const dialog = page.getByRole("dialog", { name: "Reject order?" });
  const rejectButton = dialog.getByRole("button", { name: "Reject order" });
  await expect(rejectButton).toBeDisabled();
  await dialog.getByLabel("Reason (required)").fill("Item is unavailable.");
  await expect(rejectButton).toBeEnabled();

  const rejectionRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/v1/orders/KDS-REJECT-1/reject") && request.method() === "POST"
  );
  await rejectButton.click();
  const rejectionRequest = await rejectionRequestPromise;
  expect(rejectionRequest.postDataJSON()).toMatchObject({
    reason: "Item is unavailable.",
    idempotencyKey: expect.stringMatching(/^[A-Za-z0-9._:-]{8,128}$/),
  });
  expect(state.rejectionRequests).toHaveLength(1);
  await expect(receivedCard).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
});

test("whole Received and Preparing cards drag from multiple surfaces without a handle", async ({ page, browser }, testInfo) => {
  const inputMethod = testInfo.project.name.includes("touch") ? "touch" : "mouse";
  await recordEnvironment(testInfo, browser, inputMethod);
  const state = await mockKitchenApi(page, [
    makeOrder("KDS-RECEIVED", "00001", "Awaiting Kitchen", true),
    makeOrder("KDS-PREPARING", "00002", "Preparing", true),
  ]);
  await signIn(page);

  const cases = [
    { id: "KDS-RECEIVED", displayOrderNumber: "00001", targetColumn: 1 },
    { id: "KDS-PREPARING", displayOrderNumber: "00002", targetColumn: 2 },
  ];
  for (const item of cases) {
    const card = page.locator(".kds-card:visible").filter({ hasText: `#${item.displayOrderNumber}` });
    const target = page.locator(".kds-column").nth(item.targetColumn);
    await expect(card).toBeVisible();
    await expect(card).not.toContainText(item.id);
    await expect(card.locator(".kds-drag-handle")).toHaveCount(0);
    for (let pointIndex = 0; pointIndex < 3; pointIndex += 1) {
      await dragFromSurface(page, card, target, pointIndex, inputMethod);
      await expect(page.locator(".kds-modal")).toBeVisible();
      await expect(page.locator(".kds-modal")).toContainText(`#${item.displayOrderNumber}`);
      await expect(page.locator(".kds-modal")).not.toContainText(item.id);
      await page.locator(".kds-modal-btn--cancel").click();
      await expect(card).toBeVisible();
    }
  }
  expect(state.fulfillmentUpdates).toHaveLength(0);
});

test("kitchen queue polling never overlaps slow requests and coalesces a follow-up refresh", async ({ page }) => {
  const state = await mockKitchenApi(page, [makeOrder(ORDER_ID, "00001", "Preparing", false)]);
  let active = 0;
  let maximumActive = 0;
  let requestCount = 0;
  await page.route("**/api/v1/kitchen/queue", async (route) => {
    active += 1;
    requestCount += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 2600));
    await route.fulfill({ json: { orders: state.orders } });
    active -= 1;
  });

  await signIn(page);
  await page.waitForTimeout(5200);
  expect(requestCount).toBeGreaterThan(1);
  expect(maximumActive).toBe(1);
});

test("checklist controls work without dragging and incomplete READY is rejected with the required message", async ({ page, browser }, testInfo) => {
  await recordEnvironment(testInfo, browser, testInfo.project.name.includes("touch") ? "touch" : "mouse");
  const state = await mockKitchenApi(page, [
    makeOrder(ORDER_ID, "00009", "Preparing", false),
  ]);
  await signIn(page);

  const card = page.locator(".kds-card:visible").filter({ hasText: "#00009" });
  await expect(card).not.toContainText(ORDER_ID);
  const checkbox = card.getByRole("checkbox");
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await checkbox.click();
  await expect(checkbox).not.toBeChecked();
  expect(state.checklistUpdates).toHaveLength(2);
  expect(state.fulfillmentUpdates).toHaveLength(0);

  await page.locator(".kds-action").click();
  await expect(page.locator(".kds-toast p")).toHaveText(INCOMPLETE_MESSAGE);
  expect(state.fulfillmentUpdates).toHaveLength(0);

  await dragFromSurface(
    page,
    card,
    page.locator(".kds-column").nth(2),
    1,
    testInfo.project.name.includes("touch") ? "touch" : "mouse",
  );
  await expect(page.locator(".kds-toast p")).toHaveText(INCOMPLETE_MESSAGE);
  expect(state.fulfillmentUpdates).toHaveLength(0);
});

test("Ready cards cannot be dragged", async ({ page, browser }, testInfo) => {
  await recordEnvironment(testInfo, browser, testInfo.project.name.includes("touch") ? "touch" : "mouse");
  const state = await mockKitchenApi(page, [
    makeOrder(ORDER_ID, "00009", "Ready", true),
  ]);
  await signIn(page);

  const readyCard = page.locator(".kds-card:visible").filter({ hasText: "#00009" });
  await expect(readyCard).not.toContainText(ORDER_ID);
  await expect(readyCard).toBeVisible();
  await expect(readyCard.locator(".kds-action")).toHaveCount(0);
  await dragFromSurface(
    page,
    readyCard,
    page.locator(".kds-column").nth(1),
    1,
    testInfo.project.name.includes("touch") ? "touch" : "mouse",
  );
  expect(state.fulfillmentUpdates).toHaveLength(0);
  await expect(readyCard).toBeVisible();
});

test("a rejected stale transition restores the server-confirmed status", async ({ page, browser }, testInfo) => {
  await recordEnvironment(testInfo, browser, testInfo.project.name.includes("touch") ? "touch" : "mouse");
  const state = await mockKitchenApi(page, [
    makeOrder(ORDER_ID, "00009", "Preparing", true),
  ], { rejectReady: true });
  await signIn(page);

  await page.locator(".kds-action").click();
  const confirmButton = page.getByRole("button", { name: "Ready", exact: true });
  await expect(confirmButton).toBeVisible();
  await confirmButton.click();
  await expect.poll(() => state.fulfillmentUpdates.length).toBe(1);
  const restoredCard = page.locator(".kds-column").nth(2).locator(".kds-card:visible").filter({ hasText: "#00009" });
  await expect(restoredCard).toBeVisible();
  await expect(restoredCard).not.toContainText(ORDER_ID);
  await expect(page.locator(".kds-column").nth(1).locator(".kds-card:visible").filter({ hasText: "#00009" })).toHaveCount(0);
  expect(state.fulfillmentUpdates).toHaveLength(1);
});

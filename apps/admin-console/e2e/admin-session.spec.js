import { test, expect } from "../../cashier/node_modules/@playwright/test/index.mjs";

async function signIn(page) {
  await page.route("**/api/v1/auth/login", route => route.fulfill({
    json: { token: "admin-token-1", user: { role: "administrator", name: "Test Admin" } }
  }));
  await page.route("**/api/v1/admin/overview", route => route.fulfill({
    json: { orders: { total: 0, byStatus: {} }, paymentAttempts: {}, recentOrders: [] }
  }));
  await page.goto("/");
  await page.getByLabel("Username").fill("admin@example.test");
  await page.getByLabel("Password").fill("not-a-real-password");
  await page.getByRole("button", { name: "Sign in securely" }).click();
  await expect(page.getByRole("heading", { name: "Admin overview" })).toBeVisible();
}

test("refreshes the administrator JWT at the 13-minute boundary", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-18T12:00:00Z") });
  let refreshCount = 0;
  await page.route("**/api/v1/auth/refresh", async route => {
    refreshCount += 1;
    await route.fulfill({ json: { token: "admin-token-2" } });
  });
  await signIn(page);
  await page.clock.fastForward(13 * 60 * 1000 + 1000);
  await expect.poll(() => refreshCount).toBe(1);
  await expect(page.getByRole("heading", { name: "Admin overview" })).toBeVisible();
});

test("returns to the sign-in gate when administrator refresh fails", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-18T12:00:00Z") });
  await page.route("**/api/v1/auth/refresh", route => route.fulfill({
    status: 503,
    json: { error: { message: "refresh unavailable" } }
  }));
  await signIn(page);
  await page.clock.fastForward(13 * 60 * 1000 + 1000);
  await expect(page.getByRole("heading", { name: "Admin Console" })).toBeVisible();
  await expect(page.getByText("Your administrator session could not be refreshed. Please sign in again.")).toBeVisible();
});

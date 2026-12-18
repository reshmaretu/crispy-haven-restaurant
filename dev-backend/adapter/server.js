/* =====================================================================
  Crispy Haven API adapter (Kong -> this -> ERPNext REST).
  The Adapter serves the kiosk and staff clients; business workflows are
  delegated to the custom Frappe app through supported APIs.

  This file assembles the Express app and mounts the domain route
  controllers. Business logic lives in the service modules under
  adapter/; see config.js, erpnext.js, auth.js, order-service.js,
  payment-service.js, receipt-service.js, and routes/.

  ERPNext remains authoritative for orders, reservations, payments, stock,
  invoices, and accounting. Restaurant workflow orchestration lives in the
  crispy_haven Frappe app; the Adapter does not create ERPNext schema or data.
  ===================================================================== */

import express from "express";
import Redis from "ioredis";
import {
  port,
  erpnextFrontendUrl,
  isInfrastructureOnly,
  validateRequiredSecrets,
  validateErpnextFrontendUrl,
  paymentDemoOrigin,
  allowedOrigins,
  redisUrl
} from "./config.js";
import { erp } from "./erpnext.js";
import { configureOrderLockRedis } from "./order-service.js";
import { configureRequestLimitRedis } from "./request-limits.js";
import { auth, optionalAuth, roles } from "./auth.js";
import {
  configureReadinessRedis,
  health as healthHandler,
  ready as readyHandler
} from "./routes/health.js";
import {
  login as loginHandler,
  refresh as refreshHandler,
  logout as logoutHandler
} from "./routes/auth.js";
import {
  getMenu as getMenuHandler,
  handleImageProxy
} from "./routes/menu.js";
import {
  createOrderHandler,
  offlineOperationHandler,
  startPaymentAttemptHandler,
  getPaymentAttemptHandler,
  getPaymentAttemptQrHandler,
  cancelPaymentAttemptHandler,
  simulateCardPaymentAttemptHandler,
  getEWalletDemoStatusHandler,
  submitEWalletDemoResultHandler,
  getKitchenQueueHandler,
  getOrderChecklistsHandler,
  getOrderStatusHistoryHandler,
  listOrdersHandler,
  payOrderHandler,
  receiptHandler,
  updateChecklistHandler,
  updateOrderHandler,
  voidOrderHandler,
  refundOrderHandler,
  rejectOrderHandler
} from "./routes/orders.js";
import {
  configureStatusRedis,
  getStatus as getStatusHandler,
  getStatusEvents as getStatusEventsHandler
} from "./routes/status.js";
import { getAdminOverview as getAdminOverviewHandler } from "./routes/admin.js";
import { bodyParseError, fail, sendError } from "./server-helpers.js";

/* ---------- config validation (throws at startup if misconfigured) ---------- */
validateRequiredSecrets();
if (!validateErpnextFrontendUrl(erpnextFrontendUrl)) {
  throw new Error(
    `Invalid ERPNEXT_FRONTEND_URL: ${erpnextFrontendUrl}. Set APPROVED_IMAGE_PROXY_HOSTNAMES to the allowed deployment hostname(s) (comma-separated).`
  );
}

const app = express();
app.set("trust proxy", 1);
app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (
    origin === "http://localhost:5500" ||
    origin === "http://127.0.0.1:5500" ||
    allowedOrigins.includes(origin) ||
    (paymentDemoOrigin && origin === paymentDemoOrigin)
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }

  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization"
  );

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json({ limit: "32kb" }));

/* ---------- Redis order locks ---------- */
const lockRedis = new Redis(redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  retryStrategy: (attempt) => Math.min(attempt * 250, 1500)
});
lockRedis.on("error", (error) => console.error("[order-lock]", error.message));
configureOrderLockRedis(lockRedis);
configureRequestLimitRedis(lockRedis);
configureReadinessRedis(lockRedis);
configureStatusRedis(lockRedis);

/* ---------- routes ---------- */
app.get("/health", healthHandler);
app.get("/ready", readyHandler);

if (isInfrastructureOnly()) {
  app.use("/api/v1", (_req, res) =>
    sendError(
      res,
      503,
      "Business workflows are disabled in infrastructure-only mode.",
      {},
      "WORKFLOWS_DISABLED"
    )
  );
}

app.post("/api/v1/auth/login", loginHandler);
app.post("/api/v1/auth/refresh", auth(roles.authenticated), refreshHandler);
app.post("/api/v1/auth/logout", auth(roles.authenticated), logoutHandler);

app.get("/api/v1/menu", getMenuHandler);
app.get("/api/v1/menu/image/:item_code", handleImageProxy);

app.post("/api/v1/orders", createOrderHandler);
app.post("/api/v1/offline/operations", optionalAuth(roles.staff), offlineOperationHandler);
app.get("/api/v1/orders", auth(roles.cashier), listOrdersHandler);
app.get("/api/v1/orders/:id/status-history", auth(roles.cashier), getOrderStatusHistoryHandler);
app.get("/api/v1/kitchen/queue", auth(roles.kitchen), getKitchenQueueHandler);
app.post("/api/v1/orders/pay", auth(roles.cashier), payOrderHandler);
app.post("/api/v1/orders/:id/payment-attempts", auth(roles.cashier), startPaymentAttemptHandler);
app.get("/api/v1/orders/:id/payment-attempts/:attemptId", auth(roles.cashier), getPaymentAttemptHandler);
app.post("/api/v1/orders/:id/payment-attempts/:attemptId/qr", auth(roles.cashier), getPaymentAttemptQrHandler);
app.post("/api/v1/orders/:id/payment-attempts/:attemptId/cancel", auth(roles.cashier), cancelPaymentAttemptHandler);
app.post("/api/v1/orders/:id/payment-attempts/:attemptId/simulate-card", auth(roles.cashier), simulateCardPaymentAttemptHandler);
app.post("/api/v1/demo/payment-attempts/:attemptId/result", submitEWalletDemoResultHandler);
app.get("/api/v1/demo/payment-attempts/:attemptId/status", getEWalletDemoStatusHandler);
app.get("/api/v1/orders/:id/receipt", auth(roles.cashier), receiptHandler);
app.get("/api/v1/orders/:id/checklists", auth(roles.kitchen), getOrderChecklistsHandler);
app.patch("/api/v1/orders/:id/checklists/:checklistId", auth(roles.kitchen), updateChecklistHandler);
app.post("/api/v1/orders/:id/void", auth(roles.cashier), voidOrderHandler);
app.post("/api/v1/orders/:id/refund", auth(roles.cashier), refundOrderHandler);
app.post("/api/v1/orders/:id/reject", auth(roles.kitchen), rejectOrderHandler);
app.patch("/api/v1/orders/:id", auth(), updateOrderHandler);

app.get("/api/v1/status", getStatusHandler);
app.get("/api/v1/status/events", getStatusEventsHandler);

app.get("/api/v1/admin/overview", auth(roles.administrator), getAdminOverviewHandler);
app.use("/api/v1/admin", auth(roles.administrator));
app.all("/api/v1/admin/*", (_req, res) =>
  sendError(res, 404, "Admin API route was not found.", {}, "ROUTE_NOT_FOUND")
);
app.use("/api/v1", (_req, res) =>
  sendError(res, 404, "API route was not found.", {}, "ROUTE_NOT_FOUND")
);

/* ---------- error handling ---------- */
app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  return bodyParseError(res, error);
});

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  return fail(res, error, 502, "The restaurant system is unavailable.");
});

/* ---------- listen ---------- */
if (import.meta.main) {
  lockRedis.connect()
    .then(() => {
      app.listen(port, "0.0.0.0", () => {
        console.log(`Crispy Haven adapter listening on ${port}`);
        if (isInfrastructureOnly()) {
          console.log("[setup] infrastructure-only mode enabled; all business APIs are disabled");
        } else {
          console.log("[setup] business workflows are delegated to crispy_haven");
        }
      });
    })
    .catch((error) => {
      console.error("[order-lock] startup connection failed:", error.message);
      process.exit(1);
    });
}

/* ---------- re-exports for tests and external consumers ---------- */
export { validateErpnextFrontendUrl } from "./config.js";
export { isPublicImagePath, encodeImagePath, streamWebToResponse } from "./utils.js";
export { erp } from "./erpnext.js";
export { handleImageProxy } from "./routes/menu.js";

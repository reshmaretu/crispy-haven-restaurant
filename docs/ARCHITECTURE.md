# Crispy Haven — Architecture

Multi-service restaurant ordering and fulfillment system.

## Stack

React/Vite · Kong CE · Node.js/Express API adapter · Redis order locks · ERPNext/Frappe · MariaDB

Currency and tax: PHP; menu prices include 12% VAT. All money math uses integer centavos and rounds half up once per step.

## Diagram

```mermaid
flowchart LR
  subgraph Browser[React and Vite browser apps]
    K[Kiosk]
    C[Cashier POS]
    D[Kitchen display]
    S[Status display]
  end
  V[Vite /api proxies :5183-5186]
  G[Kong CE :8003]
  A[Express API adapter :3000]
  L[(Redis order locks)]
  E[ERPNext / Frappe REST API]
  DB[(MariaDB)]
  K --> V
  C --> V
  D --> V
  S --> V
  V --> G --> A --> E --> DB
  A -. per-order locking .-> L
```

## Request flow

The browser calls `/api/v1` only. In development, each Vite app proxies those requests to Kong (`KONG_URL`, configured for the local stack at `http://localhost:8003`). Kong routes to the adapter; the adapter reads and writes ERPNext using server-only credentials. The adapter is the contract and business-rule layer, not a Frappe custom app.

Kong's proxy is bound to the local host port `8003`; its Admin API is bound to loopback on `8004`. The adapter and ERPNext are reachable only on the internal Docker network; the browser never sees the ERPNext API key or secret.

## Components

| Component | Implemented responsibility |
|---|---|
| Kiosk (`/kiosk`) | Public menu and stock display; submits item IDs, quantities, order type, and client reference; keeps an offline outbox in browser storage and replays through `POST /orders`. |
| Cashier (`/cashier`) | Staff order queue and menu; creates and saves eligible unpaid orders; Cash or simulated Card/E-Wallet payments; receipt, eligible void, full refund, and handover. |
| KDS (`/kds`) | Staff kitchen queue; checklist updates, fulfillment transitions, and reasoned rejection of Received orders. |
| Status (`/status`, `/display`) | Public, read-only, active status board; polls the approved snapshot. |
| Kong | Route matching, JWT verification on staff routes, CORS, and rate limits for login and public order creation. Proxy host port `8003`; Admin API host port `8004` bound to loopback. Adapter port `3000` is internal to Docker. |
| Adapter | Login/JWT, role checks, stock/order handling, VAT/discount calculations, idempotent payment records, receipt creation, audit comments, unpaid-order expiry. |
| Redis | Shared expiring order locks for payment, fulfillment, refunds, and expiry across adapter replicas. |
| ERPNext | Source of truth for Items, stock, Users, Sales Orders and custom `ch_*` order/payment fields. |

There is no Admin route in the React router. The adapter currently answers `/api/v1/admin/*` with `501 Not Implemented`.

## Roles and access

| Application role | Current access |
|---|---|
| Public / guest | `GET /menu`, approved menu images, `POST /orders`, `GET /status`. Order creation has no price or payment fields in the React client. |
| cashier | Read orders; create/edit eligible unpaid orders; record Cash or simulated Card/E-Wallet payment; retrieve committed receipts; void eligible unpaid orders; refund completed orders; hand over ready orders. |
| kitchen_staff | Read the kitchen queue; update checklists; advance allowed fulfillment stages; reject eligible Received orders with a reason. |
| administrator | Standard Frappe role used only by the built-in Administrator account. No application Admin API is implemented. |

The repository does not implement `cashier_manager`, `kitchen_lead`, or
`restaurant_manager` application capabilities. Do not grant those roles or
describe them as implemented.

Login maps ERPNext role names to JWT claims. JWTs are signed by the adapter, issued for 30 minutes, and held in browser memory; refresh is attempted within the final two minutes. Kong verifies JWT signature/expiry for protected routes. The adapter separately enforces role and transition rules. ERPNext API keys stay in adapter environment variables.

## API contract

The complete method, audience, and purpose dictionary is maintained in the
root [README API Dictionary](../README.md#api-dictionary). All browser apps
call `/api/v1` through their Vite proxy to Kong.

| Frontend | Contract use |
|---|---|
| Kiosk | `GET /menu`, menu-image URLs, and `POST /orders`; offline orders are queued locally and replayed through `POST /orders`. |
| Cashier | Auth, menu, order list/create/edit, direct and attempt-bound payment, capability-bound demo payment status/result, receipt, void, refund, and allowed handover. |
| KDS | Kitchen queue, checklist updates, allowed fulfillment transitions, and `POST /orders/:id/reject` for still-Received orders. Checklist data is included in the queue response. |
| Status Board | Polls `GET /status`; it does not currently use the registered SSE endpoint. |

`POST /offline/operations`, `GET /orders/:id/status-history`,
`GET /orders/:id/checklists`, and `GET /status/events` are registered but have
no current UI consumer. `/api/v1/admin/*` returns `501 Not Implemented`.

## Billing rules

Menu prices are VAT-inclusive (12%). Work in integer centavos and round half up once per step.

| Transaction | Formula |
|---|---|
| Regular | `taxable = round(gross / 1.12)`; `VAT = gross − taxable`; `payable = gross` |
| Senior Citizen / PWD | `base = round(gross / 1.12)` VAT-exempt; `discount = round(base × 0.20)`; `VAT = 0`; `payable = base − discount` |
| Change due (cash) | `change = max(0, tender − payable)`; tender must be at least payable |

Worked example, gross ₱560.00: Regular → taxable ₱500.00, VAT ₱60.00, payable ₱560.00. Senior/PWD → VAT-exempt base ₱500.00, discount ₱100.00, payable ₱400.00. Payable is derived by subtraction so receipt lines always add up.

Payment methods implemented: **Cash, simulated Card, and simulated E-Wallet**. E-Wallet is available as a simulated payment method; no E-Wallet credentials are entered or stored. Do not describe E-Wallet as a real acquirer integration or settlement.

## Known gaps

| Gap | Current fact | Consequence |
|---|---|---|
| Admin features | Gateway route exists; adapter returns `501`; React has no Admin route/API client | Do not describe admin menu, stock, session, analytics or audit endpoints as implemented |
| Card processing | Simulated cashier interaction; records a Card method without an acquiring processor | Do not treat a Card status as a real authorization or settlement |
| E-Wallet payment | Implemented as a simulated payment method; available in the cashier POS alongside Cash and simulated Card. | Describe E-Wallet as implemented (simulated), not as a real acquirer integration. |
| Audit reliability | ERPNext Comment write is fire-and-forget; does not block the API response | Payment can succeed while its audit comment fails; monitor adapter logs |
| Unpaid stock reservation | Pending orders expire after `UNPAID_ORDER_TTL_MINUTES` (default 30); sweep releases stock and cancels | Set a timeout appropriate to operations |
| Payment lock | Redis shared expiring per-order lock; same-key sequential replay | ERPNext payment writes are not atomic with audit comments across replicas |
| Browser session | JWT is memory-only | Reloading the page requires staff to sign in again |
| Public order limit | Kong rate-limits public order creation to 30 requests/minute (local policy) | Basic abuse protection, not a durable global quota across gateway instances |

## Run and verify

From the project root, follow the [infrastructure setup guide](../dev-backend/infrastructure/README.md) to create the ignored `.env` and start the application and Frappe stacks. Run application checks with:

```powershell
npm.cmd --prefix .\apps\kiosk test
npm.cmd --prefix .\apps\kiosk run build
npm.cmd --prefix .\apps\cashier run test:e2e
npm.cmd --prefix .\apps\cashier run build
npm.cmd --prefix .\apps\kds run build
npm.cmd --prefix .\apps\status-board run build
npm.cmd --prefix .\dev-backend\adapter test
```

The Vite apps serve on `http://localhost:5183` through `http://localhost:5186`; each proxies `/api` to Kong. Set `KONG_URL` to the local Kong proxy when it is not at `http://localhost:8003`. Historical setup details are in [`../legacy/docs/local-setup-guide.md`](../legacy/docs/local-setup-guide.md).

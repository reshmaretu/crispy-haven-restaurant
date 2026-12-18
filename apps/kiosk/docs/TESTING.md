# Kiosk Verification Matrix

## Automated re-run — 2026-12-18

- Unit/component suite: **62/62 passed** (`npm test`).
- Production build: **passed** (`npm run build`).
- Offline replay now persists the server order number, authoritative total, currency, and table label; the kiosk replaces the estimated offline total after successful sync.
- Dine-in table labels (optional, T07 format) are sent through the Adapter and persisted in ERPNext; Take-out rejects a table label. Client-reference idempotency includes the table label.
- A permanent 4xx rejection is stored with its server message, moves the active kiosk back to review when still on that order, and raises a persistent rejected-queue notice. A 5xx or response missing the authoritative total stays pending.
- These are local automated checks; they do not prove a live order submission or offline replay against ERPNext.

## Automated re-run — 2026-12-17 (historical)

- Unit/component suite: **59/59 passed** (`npm test`).
- Production build: **passed** (`npm run build`).
- Live gateway probe from Laptop A: `GET /api/v1/menu` through the configured Vite proxy returned HTTP 200 from the Crispy Haven Kong endpoint on Laptop C. A fresh order-creation workflow was not run in this re-run.
- Browser screenshot evidence with DevTools Network open and the matching request/response selected: **not captured in this run**. Existing screenshots are not being relabeled as new evidence.

Lead tester: **Jay Mark Cama — signed off**  
Component owner: **Kaizen Macaraeg — sign-off blank**

## Fresh-repository verification report

**Run date:** 2026-12-14  
**Repository:** `C:\web\crispy-haven-restaurant`

| Check | Result | Evidence |
|---|---|---|
| Clean install | Passed | `npm ci` |
| Unit tests | Passed — 58/58 | Fresh-repository test output |
| Production build | Passed | `vite build` |
| Separate-machine install | Pending | Second laptop unavailable |

The fresh-repository result proves local clean install/test/build only.

## Evidence locations and naming

- **System Screens:** clean full-browser System Screens (maximized app browser, no DevTools; browser chrome and taskbar retained) are stored in the app root kiosk-screens/ and mirrored under docs/system-screens/kiosk/.
- **Screenshot evidence:** qualifying current DevTools Network captures are mirrored in the flat repository-wide docs/screenshot-evidence/ directory. The original app-local docs/screenshot-evidence/ copy is retained for app ownership; do not create per-app subfolders under the root evidence directory. Capture the full desktop with DevTools Network selected, the actual request selected, response/details visible, and the Windows taskbar clock visible. Deployment, installation, clean System Screens, test-run captures, and Console diagnostics remain distinct evidence types and must not be relabeled as Network proof.
- Use lowercase, hyphen-separated filenames matching the test ID and scenario. Only link files that exist; pending evidence stays marked pending.

## System Screens (fixture UI captures)

[Kiosk customer menu](../../../docs/system-screens/kiosk/kiosk-customer-menu.png) · [Kiosk cart review](../../../docs/system-screens/kiosk/kiosk-cart-review.png) · [Kiosk order review](../../../docs/system-screens/kiosk/kiosk-order-review.png) · [Kiosk order submitted](../../../docs/system-screens/kiosk/kiosk-order-created.png)


## Required DevTools screenshot evidence


- ki-04-menu-and-categories.png - fresh live DevTools Network capture recorded 2026-12-18; mirrored at ../../../docs/screenshot-evidence/ki-04-menu-and-categories.png
- ki-05-order-created.png — pending fresh DevTools capture
- ki-06-offline-queue-replay.png — pending fresh DevTools capture

## Verification environment

Run live checks against the integrated development environment: the dockerized
Kong + Adapter stack (`scripts/infra/up-application.ps1`, proxy
`http://127.0.0.1:8003`) and, for menu/order data, the dockerized
Frappe/ERPNext stack (`scripts/infra/up-frappe.ps1`) with the seeded catalog
(see `dev-backend/infrastructure/erpnext/docs/README.md`). Never run against a
shared or live service.

## Run instructions

```powershell
cd apps\kiosk
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm ci
npm run dev
```

The checked-in `.env.example` uses `http://localhost:8003` for a single-machine setup. For Topology B, set `KONG_URL=http://<Laptop-C-private-LAN-IP>:8003` in `apps/kiosk/.env`; `localhost:8003` is wrong when Kong runs on Laptop C. Open `http://localhost:5183`, then confirm
`/api/v1/menu` is requested from the Kiosk origin and proxied to Kong. No
browser request should go directly to Adapter or Frappe.

Run the automated checks:

```powershell
npm test
npm run build
```

The **Screenshot** column links only to existing, relevant captures outside
`system-screens/`. A dash means a matching screenshot still needs to be
captured. Linked screenshots document only what is visible in them; they do
not upgrade a pending or simulated test to a pass.

| ID | Check | Command / action | Expected result | Evidence | Screenshot | Status |
|---|---|---|---|---|---|---|
| KI-01 | Clean dependency install | `npm ci` in clean copy | No lockfile drift or install error | Console log | — | Passed — fresh repo |
| KI-02 | Unit tests | `npm test` | 62/62 pass | Test log | — | Passed — Laptop A rerun 2026-12-18 |
| KI-03 | Production build | `npm run build` | `dist` generated | `ki-02-kiosk-tests.png` | — | Passed on 2026-12-16 — fresh repo |
| KI-04 | Menu and categories | Load menu through Kong | Approved products/categories and images render | Live Laptop C Kong GET /api/v1/menu returned 200; 8 categories, 47 menu items; product image requests returned 200 | ../../../docs/screenshot-evidence/ki-04-menu-and-categories.png | Passed - fresh live UI + selected DevTools GET/response captured 2026-12-18 |
| KI-05 | Order creation | Create Dine-in with optional T07 table and Take Out | Server-priced order and public reference returned; Dine-in table persists in ERPNext; Take-out has no table; idempotent replay rejects changed table labels | Browser screenshot + ERPNext order | — | Pending live |
| KI-06 | Offline queue | Disconnect, submit, reconnect | Browser outbox replays `POST /orders` once with the original client reference; successful sync replaces the estimate with ERPNext total/currency; permanent 4xx rejection is surfaced; 5xx or missing total remains pending; `/offline/operations` is not used | Browser screenshot + network trace | — | Pending live |
| KI-07 | Retry conflict | Reuse client reference with changed payload | Conflict is surfaced, no duplicate order | Browser screenshot | — | Pending live |
| KI-08 | Image fallback | Block ERPNext image, then local image | Local image or approved placeholder appears | Browser screenshot | — | Pending live |
| KI-09 | Responsive layout | 390px and 1440px viewports | Layout remains usable | Browser screenshots | — | Passed — component |
| KI-10 | Separate-machine install | Install from fresh repository on clean laptop | `npm ci`, tests, and build pass | Screenshot set | — | Pending |
| KI-11 | Shared backend | Use backend laptop's Kong URL | Menu and order APIs respond | Deployment log/screenshot | — | Pending |

## 2026-12-17 functional recheck (installation/deployment entries unchanged)

- Live Kiosk UI loaded with HTTP 200 at `http://127.0.0.1:5183/`.
- Browser network instrumentation observed `GET /api/v1/menu` through the Kiosk Vite proxy; the corresponding live gateway probe returned HTTP 200. Menu and product imagery rendered. No order-create POST, offline replay, or ERPNext order persistence was exercised in this recheck.
- UI capture: `ui-captures/kiosk-menu-live.png`.
- Request trace: `docs/network-traces/2026-12-17-live-network.json`.
- Native DevTools Network-panel screenshot with the matching request selected remains pending; the current image is an app-only screenshot and is not represented as a DevTools capture.

## 2026-12-18 Laptop A verification rerun

- Production build: **passed** (npm run build, Vite 6.4.6).
- Unit tests: **62/62 passed** (npm test).
- Browser E2E: **passed** (npm run test:e2e); full order flow used an isolated API mock and is not live-backend proof.
- The rerun did not perform live order creation, offline replay against ERPNext, payment settlement, or cross-device propagation. Existing pending live checks and DevTools Network screenshot requirements remain pending.

## Backend remediation handoff — 2026-12-18

- Continue KI-05 order creation, KI-06 offline replay, KI-07 retry conflict, and KI-11 shared-backend verification. These remain **pending live verification**; the menu GET probe is not order-creation evidence.
- The backend source remediation is not yet deployed. Do not create a live test order during this remediation and do not use `SAL-ORD-2026-00003`; wait for the Laptop A operator's deployment/test approval. No new screenshot evidence was captured.

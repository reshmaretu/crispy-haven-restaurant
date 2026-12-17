# Kiosk Verification Matrix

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

The checked-in `.env.example` targets the integrated development Kong
`http://localhost:8003`. Open `http://localhost:5183`, then confirm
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
| KI-02 | Unit tests | `npm test` | 58/58 pass | Test log | — | Passed — fresh repo |
| KI-03 | Production build | `npm run build` | `dist` generated | `KI-02-kiosk-tests.png` | — | Passed on 2026-12-16 — fresh repo |
| KI-04 | Menu and categories | Load menu through Kong | Approved products/categories and images render | Browser screenshot | [Menu and categories](../kiosk-screens/customer-kiosk-menu.png) | Passed on 2026-12-16 |
| KI-05 | Order creation | Create Dine-in and Take Out | Server-priced order and public reference returned | Browser screenshot | `KI-05-order-created.png` | Passed on 2026-12-16 |
| KI-06 | Offline queue | Disconnect, submit, reconnect | Browser outbox replays `POST /orders` once with the original client reference; `/offline/operations` is not used | Browser screenshot | — | Pending live |
| KI-07 | Retry conflict | Reuse client reference with changed payload | Conflict is surfaced, no duplicate order | Browser screenshot | — | Pending live |
| KI-08 | Image fallback | Block ERPNext image, then local image | Local image or approved placeholder appears | Browser screenshot | — | Pending live |
| KI-09 | Responsive layout | 390px and 1440px viewports | Layout remains usable | Browser screenshots | — | Passed — component |
| KI-10 | Separate-machine install | Install from fresh repository on clean laptop | `npm ci`, tests, and build pass | Screenshot set | — | Pending |
| KI-11 | Shared backend | Use backend laptop's Kong URL | Menu and order APIs respond | Deployment log/screenshot | — | Pending |

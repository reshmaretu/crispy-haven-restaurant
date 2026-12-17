# KDS Verification Matrix

Lead tester: **Jay Mark Cama — signed off**  
Component owner: **Grecko Casilang — sign-off blank**

## Verification environment and run instructions

Run live checks against the integrated development environment: the dockerized
Kong + Adapter stack (`scripts/infra/up-application.ps1`, proxy
`http://127.0.0.1:8003`), the dockerized Frappe/ERPNext stack
(`scripts/infra/up-frappe.ps1`) with the seeded catalog, and a Kitchen Staff
account created in the Frappe frontend (see
`dev-backend/infrastructure/erpnext/docs/README.md`). Never run against a
shared or live service.

```powershell
cd apps\kds
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm ci
npx playwright install chromium
npm run dev          # http://localhost:5185
npm run build
npx playwright test --workers=1
```

Install Chromium after `npm ci` if Playwright reports that its browser
executable is missing. Each app's locked Playwright version may require a
different Chromium revision.

The checked-in `.env.example` targets the integrated development Kong
`http://localhost:8003`. Confirm in browser DevTools that `/api/v1/...` is
requested from the KDS origin and proxied to Kong; no browser request goes
directly to Adapter or Frappe.

## Fresh-repository verification report

**Run date:** 2026-12-14  
**Repository:** `C:\web\crispy-haven-restaurant`

| Check | Result | Evidence |
|---|---|---|
| Clean install | Passed | `npm ci` |
| Production build | Passed | `vite build` |
| Browser suite | Passed — 8/8 | Fresh-repository Playwright output |
| Separate-machine install | Pending | Second laptop unavailable |

The candidate-level KDS evidence remains 8/8 browser checks; fresh-repository
verification is not yet complete.

## Current one-machine redeployment run — 2026-12-17

Sales Order `SAL-ORD-2026-00001` was used only to verify scheduler-driven
unpaid-order expiry. It is now expired/cancelled, with no Payment Attempt or
Payment Entry, so it is not usable for KDS workflow tests.

The supplied 2026-12-17 screenshots show order `00002` in the KDS Received
queue. Its Start preparing request returned `403 FORBIDDEN: No permission for
Sales Order`. The Adapter fix now uses the Kitchen-authorized acceptance
operation instead of reading the Sales Order directly; retest after that fix
is deployed. Checklist completion (KD-06) is still pending. The KDS now exposes
reasoned rejection for Received orders through `POST /orders/:id/reject`, but
live verification (KD-08) is still pending. The prior KD-05 result below is
historical.

The **Screenshot** column links only to existing, relevant captures outside
`system-screens/`. A dash means a matching screenshot still needs to be
captured. Linked screenshots document only what is visible in them; they do
not upgrade a pending or simulated test to a pass.

| ID | Check | Command / action | Expected result | Evidence | Screenshot | Status |
|---|---|---|---|---|---|---|
| KD-01 | Clean dependency install | `npm ci` in clean copy | No lockfile drift or install error | Console log | — | Passed — fresh repo |
| KD-02 | Production build | `npm run build` | `dist` generated | Build log | — | Passed on 2026-12-16 — fresh repo |
| KD-03 | Browser suite | `npx playwright test --workers=1` | 8/8 pass | Playwright report | `KD-03-kds-tests.png` | Passed on 2026-12-16 — fresh repo |
| KD-04 | Kitchen login | Sign in with Kitchen Staff role | Authorized role accepted; other roles denied | Browser screenshot | `KD-04-kds-login.png` | Passed on 2026-12-16 |
| KD-05 | Queue | Load Kitchen queue | Only assigned/eligible orders appear | Supplied screenshot shows `00002` in Received; start-preparing request returned 403 | `KD-05-paid-order-queue.png` | Queue observed; retest after Adapter fix deployment |
| KD-06 | Checklist | Complete required items | READY blocked until all required checks complete | Browser screenshot | `KD-06-ready-blocked.png` + `KD-06-ready-enabled.png` | Pending — not run in current redeployment |
| KD-07 | Drag and stale state | Drag cards; reject stale transition | UI restores server-confirmed status | Browser screenshot | — | Passed — component |
| KD-08 | Rejection | Reject a Received order with a reason | KDS sends `POST /orders/:id/reject` with reason/idempotency; ERPNext records Rejected state and reason | `kds-acceptance.spec.js` (desktop and touch emulation) | — | Automated UI contract passed; live verification pending |
| KD-09 | Separate-machine install | Install from fresh repository | `npm ci`, build, tests pass | 12 screenshot set | — | Pending |
| KD-10 | Shared backend | Use backend laptop's Kong URL | Queue/checklist/READY work across devices | Deployment log/screenshot | — | Pending |


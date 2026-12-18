# KDS Verification Matrix

## Automated re-run — 2026-12-17

- Playwright UI suite: **10/10 passed** (`npm run test:e2e -- --workers=1`), including desktop mouse and Pixel 7 touch emulation. API endpoints are mocked/intercepted by the suite; this is not live kitchen-queue or checklist persistence proof.
- Production build: **passed** (`npm run build`).
- Live gateway probe from Laptop A: `GET /api/v1/menu` through the configured Vite proxy returned HTTP 200 from the Crispy Haven Kong endpoint on Laptop C. Authenticated Kitchen Staff queue/checklist/lifecycle requests were not exercised against the live backend in this run.
- Browser screenshot evidence with DevTools Network open and the matching request/response selected: **not captured in this run**. Existing screenshots are not being relabeled as new evidence.

Lead tester: **Jay Mark Cama — signed off**  
Component owner: **Grecko Casilang — sign-off blank**

## Evidence locations and naming

- **System Screens:** clean full-browser System Screens (maximized app browser, no DevTools; browser chrome and taskbar retained) are stored in the app root kds-screens/ and mirrored under docs/system-screens/kds/.
- **Screenshot evidence:** qualifying current DevTools Network captures are mirrored in the flat repository-wide docs/screenshot-evidence/ directory. The original app-local docs/screenshot-evidence/ copy is retained for app ownership; do not create per-app subfolders under the root evidence directory. Capture the full desktop with DevTools Network selected, the actual request selected, response/details visible, and the Windows taskbar clock visible. Deployment, installation, clean System Screens, test-run captures, and Console diagnostics remain distinct evidence types and must not be relabeled as Network proof.
- Use lowercase, hyphen-separated filenames matching the test ID and scenario. Only link files that exist; pending evidence stays marked pending.
- **Console diagnostic:** diagnostic-captures/kd-04-kds-login-console-diagnostic.png is diagnostic-only; it does not replace KD-04 authenticated-login or DevTools Network evidence.

## System Screens (fixture UI captures)

[KDS kitchen queue](../../../docs/system-screens/kds/kds-kitchen-queue.png) · [KDS preparing checklist](../../../docs/system-screens/kds/kds-preparing-checklist.png)


## Required DevTools screenshot evidence


- kd-04-kitchen-login.png — pending fresh DevTools capture
- kd-05-paid-order-queue.png — pending fresh DevTools capture
- kd-06-checklist.png — pending fresh DevTools capture
- kd-08-order-rejection.png — pending fresh DevTools capture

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

The checked-in `.env.example` uses `http://localhost:8003` for a single-machine setup. For the current three-machine topology, set `KONG_URL=http://<Laptop-C-LAN-IP>:8003` in `apps/kds/.env`; `localhost:8003` is wrong when Kong runs on Laptop C. Confirm in browser DevTools that `/api/v1/...` is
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
| KD-03 | Browser suite | `npm run test:e2e -- --workers=1` | 10/10 pass | Playwright report | — | Passed — 10/10 Laptop A rerun 2026-12-18 |
| KD-04 | Kitchen login | Sign in with Kitchen Staff role | Authorized role accepted; other roles denied | Browser screenshot + selected auth request/response | — | Historical sign-in UI capture only; fresh authenticated login evidence pending |
| KD-05 | Queue | Load Kitchen queue | Only assigned/eligible orders appear | Historical order `00002` observation; start-preparing request returned 403 | — | Queue observed; retest after Adapter fix deployment |
| KD-06 | Checklist | Complete required items | READY blocked until all required checks complete | Browser screenshot | `kd-06-ready-blocked.png` + `kd-06-ready-enabled.png` | Pending — not run in current redeployment |
| KD-07 | Drag and stale state | Drag cards; reject stale transition | UI restores server-confirmed status | Browser screenshot | — | Passed — component |
| KD-08 | Rejection | Reject a Received order with a reason | KDS sends `POST /orders/:id/reject` with reason/idempotency; ERPNext records Rejected state and reason | `kds-acceptance.spec.js` (desktop and touch emulation) | — | Automated UI contract passed; live verification pending |
| KD-09 | Separate-machine install | Install from fresh repository | `npm ci`, build, tests pass | 12 screenshot set | — | Pending |
| KD-10 | Shared backend | Use backend laptop's Kong URL | Queue/checklist/READY work across devices | Deployment log/screenshot | — | Pending |


## 2026-12-17 functional recheck (installation/deployment entries unchanged)

- KDS UI loaded with HTTP 200 at `http://127.0.0.1:5185/` and displayed the Kitchen Staff sign-in gate. A separate read-only `GET /api/v1/menu` probe through each of the four Vite proxies returned HTTP 200.
- No credentials were entered and no queue, checklist, start, ready, or rejection API request was made in this unauthenticated pass. The Kitchen account was independently confirmed enabled with the `Kitchen Staff` role on Laptop B; no account data was changed.
- UI capture: `ui-captures/kds-sign-in-gate.png`.
- Request trace: `docs/network-traces/2026-12-17-live-network.json` (no API requests observed before sign-in).
- Native DevTools Network-panel screenshot remains pending. The current image is an app-only screenshot, not a DevTools capture.

## 2026-12-18 Laptop A verification rerun

- Production build: **passed** (npm run build, Vite 6.4.6).
- Playwright browser suite: **10/10 passed** on the complete repeat run (`npx playwright test --workers=1`), covering desktop mouse and Pixel 7 touch emulation. An earlier full rerun had one transient Pixel 7 drag/modal timeout (9/10); the isolated failing case then passed, and the complete repeat passed 10/10. Keep the touch-drag interaction under observation until a further stable run.
- API behavior is intercepted by the test suite; this does not prove live kitchen queue, checklist persistence, acceptance, READY, or rejection against ERPNext. Existing pending live checks and DevTools Network screenshot requirements remain pending.

## Backend remediation handoff — 2026-12-18

- KD-06 checklist/READY and KD-08 rejection remain **pending live ERPNext verification**. The kitchen rejection-without-advance path now uses the internal reservation-release helper in source, while rejection with an advance retains its existing reconciliation path.
- The source fix has not been deployed to the live application stack. Do not use the protected order `SAL-ORD-2026-00003` for KDS or expiry testing. Continue the existing KD-IDs with a new disposable order after deployment and operator approval; no new screenshots were captured.

# Cashier Verification Matrix

## Automated re-run — 2026-12-17

- Playwright UI suite: **35/35 passed** (`npm run test:e2e -- --workers=1`). The suite intercepts/mocks API endpoints; it is UI-contract evidence, not live payment or ERPNext transaction proof.
- Production build: **passed** (`npm run build`). Vite emitted a non-blocking chunk-size warning for the main JavaScript bundle (520.70 kB minified).
- Live gateway probe from Laptop A: `GET /api/v1/menu` through the configured Vite proxy returned HTTP 200 from the Crispy Haven Kong endpoint on Laptop C. Authenticated cashier login, payment, receipt and refund were not exercised against the live backend in this run.
- Browser screenshot evidence with DevTools Network open and the matching request/response selected: **not captured in this run**. Existing screenshots are not being relabeled as new evidence.

Lead tester: **Jay Mark Cama — signed off**  
Component owner: **Ana Christshabelle Soriano — sign-off blank**

## Fresh-repository verification report

**Run date:** 2026-12-14  
**Repository:** `C:\web\crispy-haven-restaurant`

| Check | Result | Evidence |
|---|---|---|
| Clean install | Passed | `npm ci` |
| Production build | Passed | `vite build` |
| Browser suite | Passed — 29/29 after serial rerun of the four startup/timeouts | Playwright output |
| Separate-machine install | Pending | Second laptop unavailable |

The serial rerun passed all four previously timed-out cases.

## Evidence locations and naming

- **System Screens:** clean full-browser System Screens (maximized app browser, no DevTools; browser chrome and taskbar retained) are stored in the app root cashier-screens/ and mirrored under docs/system-screens/cashier/.
- **Screenshot evidence:** qualifying current DevTools Network captures are mirrored in the flat repository-wide docs/screenshot-evidence/ directory. The original app-local docs/screenshot-evidence/ copy is retained for app ownership; do not create per-app subfolders under the root evidence directory. Capture the full desktop with DevTools Network selected, the actual request selected, response/details visible, and the Windows taskbar clock visible. Deployment, installation, clean System Screens, test-run captures, and Console diagnostics remain distinct evidence types and must not be relabeled as Network proof.
- Use lowercase, hyphen-separated filenames matching the test ID and scenario. Only link files that exist; pending evidence stays marked pending.

## System Screens (fixture UI captures)

[Cashier order queue](../../../docs/system-screens/cashier/cashier-order-queue.png) · [Cashier order details](../../../docs/system-screens/cashier/cashier-order-details.png)


## Required DevTools screenshot evidence


- `ch-04-role-denial.png` — historical DevTools Network capture exists; fresh current-source retest pending
- `ch-05-order-queue.png` — historical DevTools Network capture exists; fresh current-source retest pending
- ch-06-payment-methods.png — pending fresh DevTools capture
- ch-07-receipt.png — pending fresh DevTools capture
- ch-08-refund.png — pending fresh DevTools capture

## Verification environment and run instructions

Run live checks against the integrated development environment: the dockerized
Kong + Adapter stack (`scripts/infra/up-application.ps1`, proxy
`http://127.0.0.1:8003`), the dockerized Frappe/ERPNext stack
(`scripts/infra/up-frappe.ps1`) with the seeded catalog, and a Cashier staff
account created in the Frappe frontend (see
`dev-backend/infrastructure/erpnext/docs/README.md`). Never run against a
shared or live service.

```powershell
cd apps\cashier
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm ci
npx playwright install chromium
npm run dev          # http://localhost:5184
npm run build
npx playwright test --workers=1
```

Install Chromium after `npm ci` if Playwright reports that its browser
executable is missing. Each app's locked Playwright version may require a
different Chromium revision.

The checked-in `.env.example` uses `http://localhost:8003` for a single-machine setup. For the current three-machine topology, set `KONG_URL=http://<Laptop-C-LAN-IP>:8003` in `apps/cashier/.env`; `localhost:8003` is wrong when Kong runs on Laptop C. In browser DevTools, `/api/v1/...` appears under the
Cashier origin (`http://localhost:5184`) because Vite forwards it server-side.
To verify that second hop, watch Kong/Adapter logs while refreshing the app:

```powershell
docker compose --project-name crispy-haven-application --project-directory C:\web\crispy-haven-restaurant `
  --env-file .env -f dev-backend/infrastructure/compose/application.yaml logs -f kong adapter
```

No browser request goes directly to Adapter or Frappe. If `.env` already exists,
do not copy the example over it; retain its configured values.

## Current one-machine redeployment run — 2026-12-17

Sales Order `SAL-ORD-2026-00001` was used only to verify scheduler-driven
unpaid-order expiry. It is now expired/cancelled, with no Payment Attempt or
Payment Entry, and must not be used for payment or receipt testing.

The supplied 2026-12-17 screenshots show Cash payment for `00002` recorded as
`ADVANCE_CONFIRMED`, with a Payment Entry and receipt. The Cashier list
incorrectly labeled that known state as unknown; the source fix labels it
“Payment recorded” without changing the separate “fully paid” state. Reload or
redeploy Cashier to see the updated label. CH-06's Cash path is observed, while
Card and E-Wallet/Maya are untested. The receipt is visible for CH-07;
print-dialog verification remains pending.

The current source also includes saved unpaid-order edits and guarded void,
plus QR attempt-state handling and a full committed receipt. The focused UI
tests cover the order-edit, void, receipt, and QR-state contracts with mocked
API responses; these are not live-backend proof. Rebuild/reload Cashier before
the next live order run. No backend migration is needed for these UI changes.

## Verification matrix

The **Screenshot** column links only to existing, relevant captures outside
`system-screens/`. A dash means a matching screenshot still needs to be
captured. Linked screenshots document only what is visible in them; they do
not upgrade a pending or simulated test to a pass.

| ID | Check | Command / action | Expected result | Evidence | Screenshot | Status |
|---|---|---|---|---|---|---|
| CH-01 | Clean dependency install | `npm ci` in a copied clean component folder | No lockfile drift or install error | Console log | — | Passed — fresh repo |
| CH-02 | Production build | `npm run build` | `dist` generated with no error | Build log | — | Passed — fresh repo |
| CH-03 | Browser suite | `npm run test:e2e -- --workers=1` | All browser scenarios pass | Playwright report | — | Passed — 35/35 Laptop A rerun 2026-12-18 |
| CH-04 | Login and role denial | Sign in as Cashier; try forbidden role | Cashier accepted, forbidden role denied | Historical DevTools Network capture: ch-04-role-denial.png | ../../../docs/screenshot-evidence/ch-04-role-denial.png | Historical capture only; fresh authenticated role-denial retest pending |
| CH-05 | Menu/order queue | Load menu, search/filter, create Dine-in and Take Out | Server-priced order appears with line items and the same human-readable number shown on Kiosk/Status Board | Historical DevTools Network capture: ch-05-order-queue.png | ../../../docs/screenshot-evidence/ch-05-order-queue.png | Historical capture only - live lifecycle retest pending |
| CH-06 | Payment methods | Exercise Cash, Card, E-Wallet/Maya simulation | Correct server result and no provider settlement claim | Cash response for `00002`: `ADVANCE_CONFIRMED` with Payment Entry | — | Partial — Cash observed; label fix needs reload/redeploy; Card and E-Wallet/Maya pending |
| CH-07 | Receipt | Complete a payment and inspect/print receipt | Receipt fields and print dialog match server result | Supplied screenshot shows receipt for `00002` | — | Partial — receipt displayed; print-dialog verification pending |
| CH-08 | Refund | Complete order, confirm full refund reason | Full refund succeeds; partial/privileged flows denied | Browser screenshot | — | Pending live |
| CH-09 | Network failure | Disconnect backend or return 5xx | No success-shaped fallback; retry/error shown | Browser screenshot | — | Pending live |
| CH-10 | Responsive layout | Desktop, tablet, narrow viewport | Three-panel/tablet/single-pane layouts remain usable | Browser screenshots | — | Passed — component |
| CH-11 | Separate-machine install | Install from the fresh repository on the clean laptop | `npm ci`, build, and tests pass | 12 screenshot set | — | Pending |
| CH-12 | Live shared backend | Use the backend laptop's Kong URL | Login, menu, order, payment, receipt succeed | Deployment log/screenshot | — | Pending |
| CH-13 | Saved edits and guarded void | Save an unpaid order edit; attempt void with reason and confirmation | `PATCH /orders/:id` persists item changes; `POST /orders/:id/void` carries reason/idempotency; only eligible Received unpaid orders expose void | Focused `cashier-pos.spec.js` tests | — | Automated UI contract passed; live verification pending |

## Public QR-demo check (Cloudflare Quick Tunnel preferred)

For a phone or tablet on a different network, use the Cloudflare Quick Tunnel
to expose only Laptop A's Cashier preview. No paid domain or Tailscale client
is required on the customer device.

On Laptop A, start the tunnel in a dedicated PowerShell window:

~~~powershell
& 'C:\Program Files (x86)\cloudflared\cloudflared.exe' tunnel --url http://127.0.0.1:5184 --no-autoupdate
~~~

Copy the generated HTTPS URL printed by cloudflared. Set
VITE_CASHIER_PUBLIC_URL in apps/cashier/.env to that exact URL, then rebuild
Cashier and start its preview on 127.0.0.1:5184. The URL is embedded at build
time; if the tunnel restarts with a different hostname, update the value and
rebuild before generating another QR code. Do not commit the generated URL.

Open the QR from a phone/tablet on a separate network and verify that the
simulated E-Wallet QR opens the Cashier-hosted demo page. The public tunnel
must point only to Cashier; never tunnel Kong, Kong Admin, Adapter, Frappe,
MariaDB, or Redis. Tailscale Funnel on Laptop A is an optional alternate.

The QR is simulation only; do not describe it as a real QRPH, Maya, GCash,
bank, or provider settlement.

## 2026-12-17 functional recheck (installation/deployment entries unchanged)

- Cashier UI loaded with HTTP 200 at `http://127.0.0.1:5184/` and displayed the staff sign-in gate. A separate read-only `GET /api/v1/menu` probe through each of the four Vite proxies returned HTTP 200.
- No credentials were entered and no login, order retrieval, payment, receipt, or refund API request was made in this unauthenticated pass. The existing Cashier and Kitchen accounts were independently confirmed enabled with their expected roles on Laptop B; no account data was changed.
- UI capture: `ui-captures/cashier-sign-in-gate.png`.
- Request trace: `docs/network-traces/2026-12-17-live-network.json` (no API requests observed before sign-in).
- Native DevTools Network-panel screenshot remains pending. The current image is an app-only screenshot, not a DevTools capture.

## 2026-12-18 Laptop A verification rerun

- Production build: **passed** (npm run build, Vite 6.4.6). Vite emitted a non-blocking warning that the main minified JS chunk is over 500 kB.
- Playwright browser suite: **35/35 passed** (npm run test:e2e -- --workers=1).
- The browser suite uses isolated/mocked API behavior for its UI contract checks; it does not prove live ERPNext payment, receipt, refund, or cross-device behavior. Existing pending live checks and DevTools Network screenshot requirements remain pending.

## Backend remediation handoff — 2026-12-18

- CH-06 Card and E-Wallet/Maya live behavior remains **pending**. The isolated Frappe demo settings and Kong status route are configured, but no payment attempt, QR issuance, simulated result, or status poll was initiated during remediation.
- The Cash/SRE cancellation source fix is not yet deployed to the live application stack. Do not use existing order `SAL-ORD-2026-00003` for payment or expiry tests; it remains protected and unchanged.
- Continue CH-04 through CH-13 using a new disposable order only after the source deployment gate is cleared and the Laptop A operator approves the live test. No new screenshot evidence was captured in this remediation.

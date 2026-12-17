# Cashier Verification Matrix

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

The checked-in `.env.example` targets the integrated development Kong
`http://localhost:8003`. In browser DevTools, `/api/v1/...` appears under the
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
| CH-03 | Browser suite | `npx playwright test --workers=1` | All browser scenarios pass | Playwright report | — | Passed — 29/29 fresh repo |
| CH-04 | Login and role denial | Sign in as Cashier; try forbidden role | Cashier accepted, forbidden role denied | Browser screenshot | `CH-04-role-denial` | Passed on 2026-12-16 |
| CH-05 | Menu/order queue | Load menu, search/filter, create Dine-in and Take Out | Server-priced order appears with line items and the same human-readable number shown on Kiosk/Status Board | Browser screenshot | `CH-05-order-queue.png` | Passed on 2026-12-6 |
| CH-06 | Payment methods | Exercise Cash, Card, E-Wallet/Maya simulation | Correct server result and no provider settlement claim | Cash response for `00002`: `ADVANCE_CONFIRMED` with Payment Entry | — | Partial — Cash observed; label fix needs reload/redeploy; Card and E-Wallet/Maya pending |
| CH-07 | Receipt | Complete a payment and inspect/print receipt | Receipt fields and print dialog match server result | Supplied screenshot shows receipt for `00002` | — | Partial — receipt displayed; print-dialog verification pending |
| CH-08 | Refund | Complete order, confirm full refund reason | Full refund succeeds; partial/privileged flows denied | Browser screenshot | — | Pending live |
| CH-09 | Network failure | Disconnect backend or return 5xx | No success-shaped fallback; retry/error shown | Browser screenshot | — | Pending live |
| CH-10 | Responsive layout | Desktop, tablet, narrow viewport | Three-panel/tablet/single-pane layouts remain usable | Browser screenshots | — | Passed — component |
| CH-11 | Separate-machine install | Install from the fresh repository on the clean laptop | `npm ci`, build, and tests pass | 12 screenshot set | — | Pending |
| CH-12 | Live shared backend | Use the backend laptop's Kong URL | Login, menu, order, payment, receipt succeed | Deployment log/screenshot | — | Pending |
| CH-13 | Saved edits and guarded void | Save an unpaid order edit; attempt void with reason and confirmation | `PATCH /orders/:id` persists item changes; `POST /orders/:id/void` carries reason/idempotency; only eligible Received unpaid orders expose void | Focused `cashier-pos.spec.js` tests | — | Automated UI contract passed; live verification pending |

## Tailscale QR-demo check

For a separate demo phone, use the laptop's Tailscale IPv4 address:

```powershell
tailscale status
tailscale ip -4
```

Set `apps/cashier/.env`:

```ini
VITE_CASHIER_PUBLIC_URL=http://<laptop-tailscale-ip>:5184
```

Restart Cashier, open the Tailscale URL on the phone, and verify the
simulated E-Wallet QR opens the Cashier-hosted demo page. The Tailscale IP
normally stays stable across Wi-Fi/hotspot changes. Re-run `tailscale ip -4`
and update the URL if the device is removed/re-added or reauthenticated.

The QR is simulation only; do not describe it as a real QRPH, Maya, GCash,
bank, or provider settlement.

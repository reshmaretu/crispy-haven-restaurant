# Status Board Verification Matrix

Lead tester: **Jay Mark Cama — signed off**  
Component owner: **Christian Dwayne Caubat — sign-off blank**

## Verification environment and run instructions

Run live checks against the integrated development environment: the dockerized
Kong + Adapter stack (`scripts/infra/up-application.ps1`, proxy
`http://127.0.0.1:8003`) and, for status data, the dockerized Frappe/ERPNext
stack (`scripts/infra/up-frappe.ps1`). Never run against a shared or live
service.

```powershell
cd apps\status-board
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm ci
npm run dev          # http://localhost:5186
npm test
npm run build
```

The checked-in `.env.example` targets the integrated development Kong
`http://localhost:8003`. Confirm in browser DevTools that `/api/v1/...` is
requested from the Status Board origin and proxied to Kong; no browser request
goes directly to Adapter or Frappe.

## Fresh-repository verification report

**Run date:** 2026-12-14  
**Repository:** `C:\web\crispy-haven-restaurant`

| Check | Result | Evidence |
|---|---|---|
| Clean install | Passed | `npm ci` |
| Unit tests | Passed — 2/2 | Fresh-repository test output |
| Production build | Passed | `vite build` |
| Separate-machine install | Pending | Second laptop unavailable |

The candidate-level Status Board evidence remains 2/2 unit tests and a
production build; fresh-repository verification is not yet complete.

The **Screenshot** column links only to existing, relevant captures outside
`system-screens/`. A dash means a matching screenshot still needs to be
captured. Linked screenshots document only what is visible in them; they do
not upgrade a pending or simulated test to a pass.

| ID | Check | Command / action | Expected result | Evidence | Screenshot | Status |
|---|---|---|---|---|---|---|
| SB-01 | Clean dependency install | `npm ci` in clean copy | No lockfile drift or install error | Console log | — | Passed — fresh repo |
| SB-02 | Unit tests | `npm test` | 2/2 pass | Test log | `SB-02-status-board-tests.png` | Passed on 2026-12-16 — fresh repo |
| SB-03 | Production build | `npm run build` | `dist` generated | Build log | — | Passed — fresh repo |
| SB-04 | Public projection | Load status board through Kong | Only approved public fields appear | Browser screenshot | `SB-04-order-status.png` | Passed on 2026-12-16 |
| SB-05 | Status columns | Inject pending/preparing/ready/completed rows | Correct column mapping | Browser screenshot | — | Passed — component |
| SB-06 | Invalid source | Return malformed/stale source | Fail closed; no empty-board success | Browser screenshot | — | Passed — component |
| SB-07 | Reconnect/poll | Disconnect and reconnect | Polling via `GET /status` recovers without exposing private fields; SSE is not currently used | Browser screenshot | `SB-07-reconnect.png` + `SB-07-reconnect-2.png` | Passed on 2026-12-16 |
| SB-08 | Responsive layout | 390px and 1440px viewports | Display remains readable | Browser screenshots | `SB-08-responsive-layout.png`| Passed on 2026-12-16 |
| SB-09 | Separate-machine install | Install from fresh repository | `npm ci`, tests, build pass | 12 screenshot set | — | Pending |
| SB-10 | Shared backend | Use backend laptop's Kong URL | Public status updates across devices | Deployment log/screenshot | — | Pending |


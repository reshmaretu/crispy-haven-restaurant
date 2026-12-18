# Status Board Verification Matrix

## Automated re-run — 2026-12-17

- Unit/component suite: **2/2 passed** (`npm test`).
- Production build: **passed** (`npm run build`).
- Live gateway probe from Laptop A: `GET /api/v1/status` was **intermittent** during final checks: the same endpoint returned HTTP 200 with `{"orders":[]}` on some requests and HTTP 503 (`DEPENDENCY_UNAVAILABLE`, stale public status source) on others. The four app proxies showed mixed results in the final pass (5183/5184: 503; 5185/5186: 200). Treat public status-source freshness as an open live-verification issue; an empty projection does not prove cross-device order propagation.
- Browser screenshot evidence with DevTools Network open and the matching request/response selected: **not captured in this run**. Existing screenshots are not being relabeled as new evidence.

Lead tester: **Jay Mark Cama — signed off**  
Component owner: **Christian Dwayne Caubat — sign-off blank**

## Evidence locations and naming

- **System Screens:** clean full-browser System Screens (maximized app browser, no DevTools; browser chrome and taskbar retained) are stored in the app root status-board-screens/ and mirrored under docs/system-screens/status-board/.
- **Screenshot evidence:** qualifying current DevTools Network captures are mirrored in the flat repository-wide docs/screenshot-evidence/ directory. The original app-local docs/screenshot-evidence/ copy is retained for app ownership; do not create per-app subfolders under the root evidence directory. Capture the full desktop with DevTools Network selected, the actual request selected, response/details visible, and the Windows taskbar clock visible. Deployment, installation, clean System Screens, test-run captures, and Console diagnostics remain distinct evidence types and must not be relabeled as Network proof.
- Use lowercase, hyphen-separated filenames matching the test ID and scenario. Only link files that exist; pending evidence stays marked pending.

## System Screens (fixture UI captures)

[Status Board order columns](../../../docs/system-screens/status-board/status-board-order-columns.png)


## Required DevTools screenshot evidence


- sb-04-order-status.png - fresh current-source DevTools Network capture recorded 2026-12-18; response was HTTP 200 with an empty orders array; mirrored at ../../../docs/screenshot-evidence/sb-04-order-status.png
- `sb-07-reconnect.png` and `sb-07-reconnect-2.png` — historical DevTools Network captures exist; fresh current-source retest pending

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

The checked-in `.env.example` uses `http://localhost:8003` for a single-machine setup. For the current three-machine topology, set `KONG_URL=http://<Laptop-C-LAN-IP>:8003` in `apps/status-board/.env`; `localhost:8003` is wrong when Kong runs on Laptop C. Confirm in browser DevTools that `/api/v1/...` is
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
| SB-02 | Unit tests | `npm test` | 3/3 pass | Test log | — | Passed — 3/3 Laptop A rerun 2026-12-18 |
| SB-03 | Production build | `npm run build` | `dist` generated | Build log | — | Passed — fresh repo |
- sb-04-order-status.png - fresh current-source DevTools Network capture recorded 2026-12-18; response was HTTP 200 with an empty orders array; mirrored at ../../../docs/screenshot-evidence/sb-04-order-status.png
| SB-05 | Status columns | Inject pending/preparing/ready/completed rows | Correct column mapping | Browser screenshot | — | Passed — component |
| SB-06 | Invalid source | Return malformed/stale source | Fail closed; no empty-board success | Browser screenshot | — | Passed — component |
| SB-07 | Reconnect/poll | Disconnect and reconnect | Polling via GET /status recovers without exposing private fields; SSE is not currently used | Historical DevTools Network captures: sb-07-reconnect.png, sb-07-reconnect-2.png | ../../../docs/screenshot-evidence/sb-07-reconnect.png + ../../../docs/screenshot-evidence/sb-07-reconnect-2.png | Historical captures only; current backend recovery and cross-app propagation remain unverified |
| SB-08 | Responsive layout | 390px and 1440px viewports | Display remains readable | Historical responsive capture | `test-evidence/sb-08-responsive-layout.png` | Historical UI capture; rerun against current source pending |
| SB-09 | Separate-machine install | Install from fresh repository | `npm ci`, tests, build pass | 12 screenshot set | — | Pending |
| SB-10 | Shared backend | Use backend laptop's Kong URL | Public status updates across devices | Deployment log/screenshot | — | Pending |


## 2026-12-17 functional recheck (installation/deployment entries unchanged)

- Status Board UI loaded with HTTP 200 at `http://127.0.0.1:5186/`. A separate read-only `GET /api/v1/menu` probe through each of the four Vite proxies returned HTTP 200.
- Live `GET /api/v1/status` is unstable: earlier probes returned HTTP 200 with `{"orders":[]}`, while subsequent browser and direct-proxy probes returned HTTP 503 `DEPENDENCY_UNAVAILABLE` (public order status source unavailable/stale); some probes timed out. No cross-app order-state propagation is proven.
- The failure UI exposed an ambiguity: on a failed first fetch it showed both the connection warning and the empty-board message. Fixed this in `src/features/status-board/StatusApp.jsx`: the no-active-orders message now renders only after a successful fetch with an empty projection. Added a focused regression test in `src/lib/statusBoard.test.js`.
- Post-fix Status Board checks: **3/3 tests passed** and `npm run build` passed. Laptop C was not remotely accessed; the upstream dependency remains blocked for diagnosis.
- UI capture: `ui-captures/status-board-empty-projection.png`.
- Request trace: `docs/network-traces/2026-12-17-live-network.json`.
- Native DevTools Network-panel screenshot with the status response selected remains pending. The current image is an app-only screenshot, not a DevTools capture.

## 2026-12-18 Laptop A verification rerun

- Production build: **passed** (npm run build, Vite 6.4.6).
- Unit tests: **3/3 passed** (npm test).
- Browser E2E: **passed** (npm run test:e2e); status projection and fail-closed UI used an isolated API mock.
- This does not resolve the previously observed intermittent live GET /api/v1/status 503/stale-source issue or prove cross-app order propagation. Existing pending live checks and DevTools Network screenshot requirements remain pending.
- Disposable Laptop A stack probe on 2026-12-18: Kong /health and /api/v1/menu returned HTTP 200; five consecutive read-only GET /api/v1/status requests returned HTTP 200 with an empty orders array. This confirms endpoint availability for that disposable stack only; it does not prove order propagation or the separate-machine deployment.

## Backend remediation handoff — 2026-12-18

- SB-07 current-backend recovery and SB-10 shared-backend/cross-app propagation remain **pending**. The unpaid-order scheduler is registered but dispatch/worker execution has not been verified; no live catch-up was run.
- The source remediation has not been deployed and no order was created or changed during this remediation. Continue the existing SB-IDs with an approved disposable order after deployment; do not treat an empty status projection as propagation evidence. No new screenshot evidence was captured.

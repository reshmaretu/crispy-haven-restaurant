# Verification Report — 2026-12-18

## Scope and boundaries

- Executed on Laptop A against the Crispy Haven repository.
- Browser E2E suites use isolated API mocks/intercepts. They verify frontend behavior and API contracts, not live ERPNext transactions.
- Read-only endpoint probes used the disposable Laptop A stack at 127.0.0.1:18803.
- No live deployment, database migration, backup/restore, real payment-provider call, Laptop B/C access, commit, or push was performed. Current-source remediation and isolated verification remain on Laptop A only.
- This verification report records source and test evidence only; it is not authorization to deploy or to claim a completed live end-to-end workflow.

## Frontend verification

| App | Production build | Unit tests | Browser E2E |
|---|---|---:|---:|
| Kiosk | Passed — Vite 6.4.6 (post-remediation build) | 63/63 passed (post-remediation) | Passed — isolated full order-flow mock |
| Cashier | Passed — Vite 6.4.6 (repeat build) | N/A | 35/35 passed (repeat) |
| KDS | Passed — Vite 6.4.6 (repeat build) | N/A | 10/10 passed on complete repeat (desktop mouse + Pixel 7 touch; one earlier transient touch-drag failure documented in TESTING.md) |
| Status Board | Passed — Vite 6.4.6 (repeat build) | 3/3 passed (repeat) | Passed — isolated status projection mock |
| Admin Console | Passed — Vite 6.4.6 (repeat build, repeated) | No frontend test script present | No frontend E2E suite present |

Cashier emitted a non-blocking Vite warning: its main minified JavaScript chunk exceeds 500 kB. Build succeeded.

## Adapter verification

- Adapter test suite: 169/169 passed on repeat using the package test command, which loads adapter-test-env.js (final rerun).
- Adapter npm audit: 0 vulnerabilities (final rerun).
- Frappe order-validation module: 29/29 passed on the disposable Laptop A site, including the regression that rejects non-T table prefixes.
- Frappe Application Admin module: 6/6 passed, including minimal projection authorization and denial of disabled, platform, and non-admin identities.
- Frappe payment-attempt API module: 28/28 passed.
- Frappe Decision 94 reconciliation module: 38/38 passed; reconciliation remains disabled unless an approved role and dedicated identity are configured.
- These four current-source modules were rerun in the disposable Laptop A site: 101/101 tests passed.
- Dine-in table labels now use the same strict T## contract in Kiosk, Adapter, and ERPNext; invalid-prefix regression checks passed.
- Offline queue persistence remediation: writePending now verifies the browser-storage write by reading the serialized queue back. If storage rejects or fails verification, Kiosk raises OFFLINE_QUEUE_STORAGE_UNAVAILABLE and the order is not shown as queued/confirmed. Added a regression for a simulated QuotaExceededError; the targeted queue suite passed 29/29 and the full Kiosk unit suite passed 63/63 after the change. Kiosk production build passed after the change.

Runtime admin verification remains partial: unauthenticated and invalid-JWT overview requests returned 401 in the disposable stack; the dedicated Frappe Application Admin test module passed 6/6. A successful browser sign-in and authorized live overview request have not yet been exercised.

## Dependency audit

npm audit --audit-level=high was rerun and returned 0 vulnerabilities for all five frontend apps and the Adapter (six package roots total), including the Admin Console.

- Admin Console gateway audit found an unsafe silent fallback to localhost:8000, which is not the split-machine Laptop C gateway (port 8003). The fallback was removed; KONG_URL is now mandatory, and apps/admin-console/.env.example plus README identify the private Laptop C proxy. A production build passed when pointed explicitly at the disposable Kong proxy; a build without KONG_URL now fails closed with a clear message.

- LAN demo launch finding: Kiosk, Cashier, KDS, and Status Board Vite configs intentionally default to loopback (`127.0.0.1`). Additional tablets cannot connect to those dev servers over Wi-Fi unless the launch command explicitly overrides the bind host (for example, `--host 0.0.0.0`) and Windows Firewall is restricted to the demo LAN. Keep Admin Console loopback-only. Record the exact per-device launch commands/firewall scope in the later installation/deployment instruction update; no bind defaults were broadened in this audit pass.
## Deployment/configuration audit

- All infrastructure PowerShell scripts parsed without syntax errors.
- `validate-env.ps1` completed successfully for both Frappe and Application scopes against the local ignored environment file.
- Both Application and Frappe Docker Compose configurations passed `docker compose config -q`.
- Deployment-script scan found no `compose down -v`, volume/system prune, destructive Git reset/stash/clean, force-push, or environment-file deletion commands.
- `scripts/infra/update-repository.ps1` was reviewed: it requires `main` tracking `origin/main`, a clean worktree, optional exact 40-character SHA, fetches and fast-forwards only, validates pinned Frappe submodules for Frappe scope, revalidates local env, and refuses a dirty post-update tree. It was not executed because the repository is intentionally dirty and no push is authorized yet.
- These checks validate script syntax and rendered configuration, not a redeployment. No `up-*` script was run and no live development stack was modified.
## Disposable-stack read-only probes

- Kong GET /health: HTTP 200.
- Kong GET /api/v1/menu: HTTP 200.
- Five consecutive GET /api/v1/status requests in the earlier probe: HTTP 200, each returning an empty orders array. A fresh repeat on 2026-12-18 returned HTTP 200 with an empty orders array; this still does not prove order propagation.
- A fresh read-only repeat returned Kong `/health` 200, `/api/v1/menu` 200, and `/api/v1/status` 200 with `orders: []`. The empty status projection and successful HTTP responses do not prove cross-app order propagation or a live customer order lifecycle.

## Screenshots and documentation

- Nine clean full-browser System Screens are stored under the four app-specific *-screens folders and mirrored under docs/system-screens/. Filenames are lowercase kebab-case and describe the visible app screen. These are synthetic fixture UI captures, not live-backend proof.
- Screenshot capture and further per-app TESTING.md evidence reconciliation are deferred until after the GitHub repository update and the planned Laptop B/C redeployments. The later evidence pass will use the live dev stacks and the agreed clean-System-Screen versus DevTools-Network separation.
- All System Screen Markdown links were checked: zero broken links.
- Historical DevTools Network screenshots exist for Cashier role denial/order queue and Status Board public status/reconnect; these are not fresh current-source retests. Kiosk order-created is a clean full-browser System Screen. Four 2026-12-17 app-only viewport captures are stored separately under each app docs/ui-captures/ and are not counted as full-browser System Screens or Network evidence. App-level `screenshot-evidence/` folders now contain only qualifying DevTools Network PNGs; JSON traces, deployment captures, test-run captures, and Console diagnostics are stored in separate folders. Kiosk menu/order/offline, Cashier payment/receipt/refund, and KDS login/queue/checklist/rejection still need qualifying current DevTools Network captures.
- The System Screens section in Crispy-Haven-Restaurant.docx now uses the four current app screenshots and explicitly labels them as fixture captures. The Proof of Deployment section was compared with a pre-edit backup and its extracted content is unchanged.

## Additional targeted audit and remediation

- Status Board polling audit: identified that a slow status response could overlap the fixed polling interval. Added an in-flight refresh guard and a browser E2E regression that delays the mocked status endpoint beyond the polling interval. The isolated Status Board E2E passed after accounting for React StrictMode's development-only initial effect replay. This verifies client polling behavior only; the separate disposable create-to-public-status propagation check below confirms the unpaid PAYMENT-stage path.
- Kiosk offline replay audit: identified that replay ignored failures writing the synced-order mapping, rejected-order mapping, and updated pending queue. A server-accepted order could therefore lose its local confirmation mapping or remain inconsistently queued when browser storage is unavailable.
- Remediation: synced/rejected writes now verify read-back; replay persists result mappings before removing queue entries; any failed storage write leaves the original pending queue intact. Rejected records are de-duplicated by local queue ID. Added two targeted storage-failure recovery regressions. Targeted isolated run: 2/2 passed; no broad unit suite was rerun.
- Catalog parity audit: the disposable Laptop A menu endpoint returned 47 entries, including the known CH-AUDIT-NONSTOCK disposable fixture. The remaining 46 live menu entries matched all 46 product IDs and prices in root docs/product-catalog.csv exactly. The Kiosk's current 47-item FALLBACK_MENU does not match that current catalog: it contains legacy item IDs and multiple price/category mismatches. This was a confirmed offline-catalog drift issue and is remediated below; the canonical CSV and live disposable menu agree, and the fallback catalog, regression expectations, image mapping, and public image assets now use that canonical catalog. The canonical source image assets are available under docs/item-images. Remediated: regenerated the offline fallback from the canonical CSV, verified all 46 IDs and prices against the disposable menu endpoint (excluding its CH-AUDIT-NONSTOCK fixture), synchronized all 46 image mappings, and copied the corresponding canonical assets into apps/kiosk/public/item-images. Updated fallback and image regression expectations to the canonical catalog. Targeted catalog/image/cart checks: 30/30 passed; offline queue recovery checks: 2/2 passed; Kiosk production build passed. Offline stock remains explicitly estimated (qtyAvailable=99/inStock=true); live stock remains authoritative online.
- Cashier payment-terminal close audit: found that exiting during a pending simulated Card attempt closed the terminal without first confirming cancellation. A failed cancellation could leave a pending backend attempt while the UI appeared closed. Card exit now awaits cancellation and refuses to close unless the backend confirms it; the parent close callback also fails closed. Added a targeted Playwright regression that forces cancellation HTTP 503 and verifies the terminal remains open. Targeted test: 1/1 passed.
- Cashier/Admin session lifetime audit: Adapter access JWTs expire after 15 minutes, but Cashier's client assumed 30 minutes and would refresh too late. Aligned the Cashier client TTL with the Adapter's 15-minute token lifetime (refresh begins two minutes before expiry). Admin Console previously had no refresh workflow; it now refreshes its in-memory token two minutes before the 15-minute expiry and returns to the sign-in gate if refresh fails. Cashier and Admin production builds both passed after these changes. Cashier also now coalesces concurrent near-expiry API requests behind one shared refresh promise and avoids applying a stale refresh result after a login/logout transition. Cashier production build passed after this change, and the pending-Card-cancellation regression passed again (1/1). Added an Admin Console Playwright regression using the existing Cashier Playwright dependency: the 13-minute refresh boundary and fail-closed sign-in behavior on HTTP 503 both passed (2/2). A further source audit found KDS had the same 30-minute-vs-15-minute TTL mismatch and concurrent-refresh race. KDS is now aligned to 15 minutes and coalesces concurrent refreshes with a shared promise, guarding against stale results after session changes. KDS production build and the delayed-queue regression both passed after this change (1/1). On the disposable ERPNext site, refund lifecycle tests passed 5/5, Application Admin authorization/projection tests passed 6/6, offline-operation policy/idempotency tests passed 4/4, and order access/queue/status projection/reject/void tests passed 26/26.
- KDS polling audit: kitchen queue requests could overlap when a response exceeded the 2-second polling interval. Added an in-flight guard that coalesces concurrent refresh triggers into one follow-up refresh, preserving immediate post-checklist refresh behavior without parallel queue reads. Added a delayed-endpoint Playwright regression; targeted desktop Chromium and Pixel 7 touch-emulation tests both passed (1/1 each). KDS production build passed after the change.
- Disposable full-path order propagation: created one unpaid Take-out order through the disposable Kong proxy (18803), which returned an opaque public reference and display number 00011. The Adapter-to-ERPNext create path succeeded with the canonical catalog item and total PHP 79. The public `/api/v1/status` snapshot then exposed display number 00011 in PAYMENT at version 1. The first assertion compared the opaque public reference to the intentionally separate display number and failed; corrected the verification to compare the display number, confirming the contract. This proves creation-to-public-status propagation for an unpaid order only; cashier payment, KDS acceptance, ready/completed propagation, and real device/browser integration remain outstanding. The created test order exists only in the disposable site and will expire under the configured unpaid-order TTL.
- Adapter auth/admin harness: initial invocation lacked the required JWT_SECRET and failed with a 502 from the test harness. Re-ran with a process-local isolated test-only secret; login, refresh, logout, role mapping, Admin overview authorization and projection passed 4/4. This was test setup, not a repository secret change.
- The disposable menu read was non-mutating. One unpaid order was intentionally created in the isolated disposable site for the propagation check; no production catalog or live development data was changed.

## Deployment and repository readiness checks

- Application Compose model (`application.yaml`) and Frappe Compose model (base + MariaDB + Redis + project override): both passed `docker compose config --quiet` with the current Laptop A environment and again with Topology B split-machine overrides (Laptop B Frappe bind `0.0.0.0:8081`; Laptop C Kong proxy bind `0.0.0.0:8003`, Admin loopback, Adapter targeting Laptop B `192.168.125.47:8081`, approved image host/port, and business APIs enabled). No containers were redeployed as part of this validation.
- All 20 `scripts/infra/*.ps1` files parsed with the PowerShell AST parser without syntax errors.
- `validate-env.ps1 -Scope Application` and `-Scope Frappe`: both passed on Laptop A.
- `verify-submodules.ps1`: all three pinned submodules passed (frappe_docker, hrms, nested frappe-ui).
- All five frontend production builds passed after the current changes: Kiosk, Cashier, KDS, Status Board, Admin Console. Kiosk build reports a non-blocking minified chunk-size warning (~521 kB); no build failed.
- `git diff --check`: passed (line-ending normalization warnings only).
- Branch remains `main` at `9d832018295860ef5a9c9ab0c0ef1c5e6e650a74`, tracking `origin/main`. Working tree has 142 changed/untracked entries and zero staged files; no commit or push was made. The exact change set still requires the user's final review and staging/commit/push. Deployment readiness is not yet declared until the remaining handoff checks and review are complete.

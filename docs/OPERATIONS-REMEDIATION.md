# Crispy Haven remediation and deployment handoff

**Date:** 2026-12-18  
**Repository:** https://github.com/reshmaretu/crispy-haven-restaurant  
**Starting revision:** `b798f95664a4557661f324a5b6a97a0afbd49ef6`  
**Owner:** Jay Mark

## 1. Project boundary and protected data

This work is limited to `C:\web\crispy-haven-restaurant` and positively identified Crispy Haven resources. Byte Bistro, `bb-hrms-demo`, and all Byte Bistro repositories, databases, containers, volumes, networks, credentials, and deployment files are outside scope. Isolation disclosure: a Crispy Haven Kiosk dependency-install hook unexpectedly emitted a Byte Bistro asset path and hash-match result. The install was stopped immediately. No intentional Byte Bistro deployment, write, container, database, or restart operation was performed; the hook's asset access/check means Byte Bistro may have been accessed. No further Byte Bistro inspection was performed.

The following order is protected and was not used for payment, expiry, cancellation, reservation release, or testing:

- `SAL-ORD-2026-00003` — ₱333.00 — Awaiting Payment.
- No Payment Attempt and no Sales Invoice reference were created for it during this remediation.

No live order was created or changed. No Cash, Card, E-Wallet, refund, or payment simulation was initiated. No live expiry job or scheduler catch-up was run. No database migration was run. The Adapter image was rebuilt and its container recreated; the Frappe custom image was rebuilt and the backend, frontend, short/long workers, and websocket runtime containers were recreated. Kong, database, Redis, site-init, configurator, and scheduler were not redeployed. The scheduler was intentionally stopped to protect overdue unpaid orders. No Git commit or push was made.

## 2. Architecture and authoritative data

- Four browser applications: Customer Kiosk, Cashier POS, Kitchen Display System, and Order Status Board.
- Kong CE is the API gateway and route/rate-limit layer.
- The Node/Express Adapter is the integration and orchestration boundary; it is not the authoritative business database.
- Frappe and the Crispy Haven custom app enforce business workflows and authorization.
- ERPNext owns Sales Orders, Payment Entries, Sales Invoices, stock transactions, and Stock Reservation Entries.
- MariaDB is the authoritative business-data store.
- Redis supports Frappe cache/queues and the Adapter's operational locks.
- The scheduler enqueues expiry work; background workers execute queued jobs.

The editable architecture source is `docs/architecture-diagram.mmd`. Its SVG and PNG exports were regenerated, and the DOCX architecture figure was replaced with the current export.

## 3. Stock Reservation Entry cancellation boundary

The source remediation is in:

`dev-backend/infrastructure/erpnext/custom_apps/crispy_haven/crispy_haven/api.py`

The app-owned `_cancel_active_order_stock_reservations(order)` helper selects only active Stock Reservation Entries matching the target Sales Order's `voucher_type` and `voucher_no`. It delegates to `_cancel_order_stock_reservations()`, which sets `ignore_permissions` only on each reservation document during its internal `cancel()`, restores the original flag in `finally`, and updates the Sales Order reserved quantity under the existing narrow order flag.

The helper is now used before:
- `_expire_order()`
- `void_order()`
- `reject_order()` when no advance exists
- `modify_order()` before item replacement

Kitchen rejection with an advance retains its previous reservation reconciliation path. Public API actor/session/order-state/idempotency checks remain in place. Cashier and Kitchen Staff were not granted direct Stock Reservation Entry write, create, submit, cancel, or delete permissions.

The existing `Crispy Haven Adapter Service` DocPerm rows were not changed. Its broad SRE permissions are a separate least-privilege review item.

### Transaction safety

Request/API failures continue to propagate so Frappe can roll back the request transaction. Scheduled expiry catches per-candidate errors, so it now creates a deterministic per-order savepoint and rolls that candidate back before logging and re-raising. This prevents a failed reservation cancellation from leaving partial reservation/status writes in a caught scheduler error path.

## 4. Unpaid-order expiry scheduler

The expiry TTL is ten minutes. The scheduled method is registered every minute and imports successfully. The Scheduled Job Type remains registered. Before deployment, its last_execution was null and scheduler dispatch/worker execution was unverified. The live scheduler container is now intentionally stopped (exit 137) while overdue unpaid orders are reviewed. Workers are running, but expiry scheduling is paused.

The live read-only diagnosis found:
- Three overdue submitted Sales Orders matched the method's UTC expiry filter.
- The job's `last_execution` was null.
- Inspected short/long/default queues and failed-job registries were empty.
- The scheduler log was empty.
- No matching expiry Error Log record was found.

**Root cause status:** scheduler dispatch/worker execution remains unverified. Do not manually invoke the expiry method, trigger catch-up, or use existing overdue orders to test it. Use a separate disposable site/fixture for future scheduler execution testing.

## 5. Isolated payment demonstration configuration

Only Frappe site `site1.local` in Compose project `crispy-haven-frappe` was configured. Effective site settings:

| Setting | Effective value |
|---|---|
| `crispy_haven_demo_mode` | `true` |
| `crispy_haven_demo_environment` | `isolated` |
| `crispy_haven_demo_payment_scenario` | `success` |
| `crispy_haven_demo_adapter_user` | `shared-live-adapter@example.test` |
| `crispy_haven_demo_capability_secret` | Present; 64 random bytes; value withheld |

The Adapter API key was compared to the stored API key on the configured service user by SHA-256 digest without displaying either credential. A read-only ERPNext Item resource request authenticated successfully. The secret is stored only in the Frappe site's `site_config.json`; it was not placed in frontend configuration, browser responses, screenshots, logs, documentation, or Git. The QR flow may expose a per-attempt capability, never the server secret.

Card and E-Wallet success remain unverified. No payment attempt was started.

## 6. Kong E-Wallet status route

The live Kong database was missing `demo-payment-status`. Only this route and its route-scoped rate-limit plugin were added:

| Property | Verified value |
|---|---|
| Route | `demo-payment-status` |
| Service | `crispy-haven-api` |
| Upstream | Existing Adapter service, internal port 3000 |
| Path | `~/api/v1/demo/payment-attempts/[^/]+/status$` |
| Methods | GET, OPTIONS |
| `strip_path` | `false` |
| Rate limit | 60 requests/minute |
| Rate-limit policy | `local` |

A GET probe using a synthetic attempt ID and no capability returned the Adapter's expected `401 INVALID_CAPABILITY` through Kong, not a Kong 404. This confirms route matching only; it does not prove valid-capability polling or payment success.

The declarative route already exists in `dev-backend/infrastructure/kong/kong.local.yml`. Do not rerun the full Kong import script against a partial live database. Future reconciliation must inspect first and add only the missing route/plugin; never replace existing routes.

## 7. Compose identity and deployment gate

### Application project

- Project: `crispy-haven-application`
- Exact Compose file: `dev-backend/infrastructure/compose/application.yaml`

### Frappe project

- Project: `crispy-haven-frappe`
- Compose files used by `scripts/infra/frappe-compose.ps1`:
  - `dev-backend/infrastructure/frappe/frappe_docker/compose.yaml`
  - `dev-backend/infrastructure/frappe/frappe_docker/overrides/compose.mariadb.yaml`
  - `dev-backend/infrastructure/frappe/frappe_docker/overrides/compose.redis.yaml`
  - `dev-backend/infrastructure/compose/frappe.override.yaml`

Observed live Frappe runtime: Frappe 16.65.0, ERPNext 16.63.0, HRMS 16.60.3. This differs from the repository's canonical disposable test image pin (ERPNext v16.36.0 / HRMS 16.20.1); the test pin was not changed.

Both Compose configurations validated successfully using the repository-root `.env` with `--project-directory . --env-file .env`. Required credentials were present; values were never displayed.

Deployment completed on 2026-12-18:
- `crispy-haven-application`: Adapter image rebuilt and the Adapter container force-recreated. Adapter health returned HTTP 200. Kong remained running and healthy; its existing route was probed through Kong and returned the expected `401 INVALID_CAPABILITY` from the Adapter.
- `crispy-haven-frappe`: custom image `crispy-haven-erpnext:v16.63.0` rebuilt from the current Crispy Haven source. Backend, frontend, queue-short, queue-long, and websocket containers were recreated on the new image. Backend and frontend health checks are healthy; `frappe.ping` returned HTTP 200; installed apps include Frappe 16.65.0, ERPNext 16.63.0, HRMS 16.60.3, and `crispy_haven` 0.1.0. The deployed `api.py` SHA-256 exactly matches the repository source.
- Database, Redis, Kong database, Frappe site-init, and configurator were not restarted. No `bench migrate` or site-init run was performed because this change modifies application logic only and introduces no DocType/schema migration.
- The Frappe scheduler container was stopped before the rebuild and intentionally left stopped. Do not restart it or enable expiry catch-up until overdue unpaid orders, including the protected order, have been deliberately reviewed.

The protected order `SAL-ORD-2026-00003` remains custom restaurant status `Awaiting Payment`, total ₱333.00, `advance_paid=0`; its ERPNext Sales Order status is `To Deliver and Bill`. It was not paid, cancelled, expired, reserved/released, or used for testing. No Payment Entry or payment attempt was created.

## 8. Test and evidence status

- Adapter Node suite: 169/169 passed after `npm ci` and `npm test`. ERPNext responses in these tests are mocked.
- Kong status route: live route/service/plugin verified; safe no-capability request returned Adapter capability denial.
- Adapter-to-Frappe credential owner: verified by digest comparison; read-only Item request succeeded.
- Frappe custom-app suite: run only in a unique disposable M5 test project, never against the live site. The previously completed selected M5 test set passed 101/101; this result remains valid for that selected set. A later expanded full-suite attempt ran 189 tests with 1 failure and 3 errors. A second attempt ran 190 tests with 1 setup error due to missing default Customer Group and Territory fixtures; those records were added only to the disposable test setup. A third run using the locally available v16.63.0 image was started, but no final summary was verified. Do not describe the expanded full suite as passed; the earlier 101/101 selected-test result is not invalidated by the inconclusive expanded run.
- Browser E2E and four-app live verification: not performed during this remediation; Laptop A cashier retesting and fresh DevTools Network screenshots remain pending.
- Screenshots: no new screenshots captured; existing evidence was not overwritten.

The test-only option `-FrappeTestsOnly` in `test-infra/run-m5-full-cycle.ps1` starts a unique disposable Compose project, runs the Frappe app suite, skips stock/payment/browser workflows, and cleans only its own resources. The test harness sets the disposable site's default country to Philippines.

## 9. Laptop A four-application handoff

The next manual test sequence remains:
1. Finish the outstanding Kiosk verification entries.
2. KDS.
3. Status Board.
4. Cashier.

Preserve existing testing IDs and evidence. Do not mark tests passed without observing the required behavior. Distinguish unit tests, mocked API tests, browser E2E, live Kong/Adapter integration, and live ERPNext integration. Live payment success remains pending separate approval and a new disposable order.

## 10. Manual Git handoff

Do not commit or push automatically. Before Jay Mark's manual push, review:

```powershell
Set-Location C:\web\crispy-haven-restaurant
git status --short --branch
git diff --check
git diff --stat
git diff
```

After reviewing every changed file and confirming no credentials or unrelated files are present, Jay Mark may stage the reviewed Crispy Haven files, commit, and push manually. Do not use `git reset --hard`, `git clean`, or any force-push operation.

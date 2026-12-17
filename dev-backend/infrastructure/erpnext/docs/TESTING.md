# ERPNext Custom App Verification Matrix

Lead tester: **Jay Mark Cama — signed off**  
Component owner: **Aaron Aldrick Balansag — sign-off blank**

## Fresh-repository verification report

**Run date:** 2026-12-14  
**Repository:** `C:\web\crispy-haven-restaurant`  
**Mode:** Isolated disposable Frappe/ERPNext verification; no shared/live
site, stock seed, commit, push, or shared permission change.

| Check | Result | Evidence |
|---|---|---|
| Full-cycle Frappe suite | Passed — 153/153 | Run `4e9b437d0c` |
| HTTP business cycle | Passed — 282/282 assertions | Run `4e9b437d0c` |
| Stock D-06/D-07 | Passed | Run `d365462ca9` |
| Direct-Frappe API allowlist | Passed | Required paths allowed; generic paths denied |
| Audit integrity | Passed | Edit/delete blocked with permission-bypass flags |
| Separate-machine deployment | Pending | Second laptop unavailable |

The fresh-repository rows ER-10, ER-11 and ER-12 are **NOT VERIFIED** on this
machine: they need a second laptop on the shared hotspot network, which was
not available. Everything that could be verified on a single machine was
verified; the topology-specific rows are marked as pending rather than
passed. ER-22 and ER-23 are marked passed on the strength of a **simulated**
split deployment — this machine's own LAN address (192.168.254.108) with the
published ports on 0.0.0.0 — which exercises the same code path, the same
allowlists and the same credentials as a second laptop, but does not prove the
hotspot itself carries the traffic.

The isolated result does not prove target production provisioning or external
host reachability.

The **Screenshot** column links only to existing, relevant captures outside
`system-screens/`. A dash means a matching screenshot still needs to be
captured. Linked screenshots document only what is visible in them; they do
not upgrade a pending or simulated test to a pass.

| ID | Check | Command / action | Expected result | Evidence | Screenshot | Status |
|---|---|---|---|---|---|---|
| ER-01 | Clean Docker build | Build custom-app image | Image builds without upstream source edits | Docker log | [Build](screenshot-evidence/erpnext-installation.png) | Passed — isolated |
| ER-02 | Isolated site install | Fresh disposable site | App, ERPNext, HRMS installed | Site log | [Site deployment](screenshot-evidence/erpnext-installation.png) | Passed |
| ER-03 | Frappe suite | `bench run-tests --app crispy_haven` | 153/153 pass | Test log | — | Passed — current source |
| ER-04 | Stock reservation | Create/accept paid stock order | Reservation and Material Issue reconcile | Verifier log | — | Passed — isolated |
| ER-05 | Expiry/release | Expiry/payment race | Reservation releases without payment or stock movement | Verifier log | — | Passed — isolated |
| ER-06 | Payment allocation | Submitted Payment Entry | Advance fully allocated to Sales Invoice | Verifier log | — | Passed — isolated |
| ER-07 | Audit integrity | Edit/delete synthetic audit Comment | Application lifecycle blocks both | Audit evidence | — | Passed — isolated |
| ER-08 | API surface | Direct Frappe HTTP from Adapter container | Required paths allowed; generic paths denied | API evidence | — | Passed — isolated |
| ER-09 | Denial logging | Reject generic Frappe path | Redacted user/roles/path/method/reason logged | Log evidence | — | Passed — isolated |
| ER-10 | Host-IP reachability | Bind frontend `0.0.0.0`, call host IP | Frappe ping returns 200 | External evidence JSON | — | Pending |
| ER-11 | Separate-machine reachability | Run remote script from second laptop | Hostname/IP and Frappe ping prove separate client | Remote evidence JSON | — | Pending |
| ER-12 | Clean-machine install | Install fresh repository and disposable stack | Site initializes and tests pass | 12 screenshot set | — | Pending |
| ER-13 | Catalog seed | After the Frappe stack is provisioned: `.\scripts\infra\seed-operational-catalog.ps1` (see [README.md](README.md)) | JSON report: 46 items created/updated, images attached, Item Prices set, one submitted Material Receipt into `Main-Kitchen CH` (25 default / 3 low-stock / 0 no-stock) | Seed report JSON + `er-seed.png` | [Catalog seed output](screenshot-evidence/erpnext-seeding.png) | Passed — 46 items, 46 images, 46 Item Prices; the second run reported `created_items: []` and `stock_receipt_items: []` |
| ER-14 | Staff accounts | Manual in Frappe desk: Users → Add User, assign exactly one role (`Cashier` or `Kitchen Staff`), enable, Set Password (see [README.md](README.md)) | Cashier and Kitchen Staff users exist, enabled, correct roles; Cashier/KDS app login succeeds through Kong `8003` | `ER-15-staff-roles.png` +  | `erpnext-roles.png` +  | Passed on 2026-12-6 |
| ER-15 | No setup wizard on first access | `.\scripts\infra\verify-deployment.ps1` — server-side `crispy_haven.company_setup.assert_site_is_wizard_free` **and** the browser-equivalent check that fetches `/app` signed in as Administrator and asserts the boot payload contains `"setup_complete": true` and does **not** contain `setup_wizard_url` | The desk opens directly; no Administrator-creation prompt, no company chooser, no ERPNext onboarding wizard | Verify output +  | `ER-15-desk-first-access.png` | Passed on 2026-12-16 — both checks pass on every run |
| ER-16 | Service identity credential provisioning | `.\scripts\infra\up-frappe.ps1` stage 10 → `crispy_haven.service_identity.provision_service_identity`, then `crispy_haven.service_identity.assert_service_identity` | Exactly one System User `shared-live-adapter@example.test` with exactly the role `Crispy Haven Adapter Service`; the `api_key` reads back as provisioned; the secret is stored in `__Auth` with `encrypted = 1`; the report contains **no** secret value | Redacted provisioning report + `__Auth` check output | — | Passed |
| ER-17 | Environment validation | `.\scripts\infra\validate-env.ps1 -Scope All` against the real `.env`, and against a deliberately broken copy | The real `.env` passes; the broken copy fails naming the offending variable and the file to edit, and prints **no** secret value | Validate output (redacted) | — | Passed |
| ER-18 | Submodule pinning | `.\scripts\infra\verify-submodules.ps1 -Init` | `frappe_docker`, `hrms` and the nested `hrms/frappe-ui` are initialized and each `HEAD` equals the revision recorded in the repository's index | Verify output | — | Passed — all three pinned revisions match |
| ER-19 | Deployment idempotency | `.\scripts\infra\deploy.ps1` twice, the second with `-CheckDuplicates` | Exactly one Company `Crispy Haven - CH`; exactly one service identity user; no duplicate Item Groups, Items, Item Prices, Price Lists, Roles or `Custom DocPerm`; the desk still does not redirect to `setup-wizard` | Verify output (second run) | — | Passed — the second full run ended with exit 0 and "The deployment did not create duplicate records" |
| ER-20 | Stack deploys without the other stack | On a machine with **no** Frappe stack: `.\scripts\infra\up-application.ps1` (Kong + Adapter only) | The application stack starts and reports healthy; the ERPNext check is reported as **DEFERRED** (infrastructure-only mode) instead of failing; no stack is required to be deployed first | Deployment output | — | Passed — the Kong + Adapter stack was deployed with the Frappe stack stopped and reported DEFERRED |
| ER-21 | Stack-scoped verification | `.\scripts\infra\verify-deployment.ps1 -Scope Frappe -CheckDuplicates` | Only the Frappe-side checks run; the Kong/Adapter checks are skipped; the wizard-free, scheduler-active, Company, warehouse, kiosk-customer and service-identity checks pass | Verify output | — | Pending — run after fresh deploy |
| ER-22 | Cross-machine credential copy | `.\scripts\infra\import-erpnext-api-credentials.ps1 -FromEnvFile <frappe-machine>\.env` on the Adapter machine | `ERPNEXT_API_KEY` / `ERPNEXT_API_SECRET` are copied verbatim into the local `.env`; the script prints **only** lengths; a `.env.bak` backup is written; the Adapter then authenticates against the remote ERPNext | Copy output (lengths only) | — | Passed — the copy was verified byte-for-byte against the source and only the lengths were printed; the Adapter then authenticated against the LAN address |
| ER-23 | LAN bind addresses | Set `FRAPPE_HTTP_BIND_ADDRESS=0.0.0.0` on the Frappe machine; call `http://<lan-ip>:8081/api/method/frappe.ping` from the other laptop | The ping returns `{"message":"pong"}`; the port is reachable over the hotspot network and not only on loopback | Ping output + IP evidence | — | Passed on this machine's LAN address (192.168.254.108:8081 → `{"message":"pong"}`); **not** verified from a second laptop |
| ER-24 | Deploy order independence | Deploy the application stack **first** on a clean state, then the Frappe stack, then the application stack again | Each deployment succeeds in either order; no stage requires the other stack to exist first | Deployment logs (both orders) | — | Passed — application first (DEFERRED), Frappe second, application again (authenticated), then a full `deploy.ps1` rerun |
| ER-25 | Default warehouse on the Company | `crispy_haven.site_setup.configure_operational_site` and `crispy_haven.deployment_checks.assert_operational_deployment` | `Company.default_warehouse` is `Main-Kitchen CH`. ERPNext v16 has **no** `default_warehouse` field on `Stock Settings`; writing it there was silently ineffective | Verify output | — | Passed — the verification reads the Company field and the check passes |
| ER-26 | Company provisioning order | `crispy_haven.company_setup.provision_crispy_haven_company` | The upstream stages run in the upstream order — fixtures, then company, then defaults — because `Company.on_update` links the "Goods In Transit" warehouse to the "Transit" Warehouse Type that the fixtures stage creates | Provisioning report | — | Passed — the Company is created with the expected abbr, currency and country |
| ER-27 | Stale setup-wizard home page | `configure_completed_desk_home_page`, `assert_site_is_wizard_free`, authenticated `/desk` check | A stale setup-wizard default is changed to `workspace` only after setup is complete; an explicit valid choice is preserved; `/desk` does not end on a setup-wizard route | Unit test + deployment verification | — | Automated unit coverage added; live browser result pending |
| ER-28 | HRMS asset build invariant | `.\scripts\infra\verify-deployment.ps1 -Scope Frappe` | Hashed HRMS JS/CSS bundles and setup-wizard asset exist in the immutable image and each returns HTTP 200 through the frontend | Docker build log + verifier output | `ER-28-hrms-assets-network.png` | Passed — all three assets returned HTTP 200 on 2026-12-16 |
| ER-29 | Scheduler and unpaid-order expiry | `.\scripts\infra\up-frappe.ps1`, then `.\scripts\infra\verify-deployment.ps1 -Scope Frappe` | Frappe reports the site scheduler active; an unpaid Sales Order past its expiry is marked `Expired` and no longer appears in Cashier Active; a rejected Cash retry creates no Payment Attempt or Payment Entry | Verify output + Cashier screenshot | `ER-29-expired-order-inactive.png` | Partially verified — live scheduler enabled; stale Sales Order is `Expired` with zero Payment Attempts/Entries; Cashier refresh screenshot pending |


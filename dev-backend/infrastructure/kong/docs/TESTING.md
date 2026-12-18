# Kong + Adapter Verification Matrix

Lead tester: **Jay Mark Cama — signed off**  
Component owner: **Jay Mark Cama — signed off**

## Fresh-repository verification report

**Run date:** 2026-12-14  
**Repository:** `C:\web\crispy-haven-restaurant`  
**Mode:** Fresh local `main` worktree; no staging, commit, push, or shared/live
service mutation.

| Check | Result | Evidence |
|---|---|---|
| Adapter clean install | Passed | `npm ci` from the fresh repository |
| Adapter suite | Passed — 162/162 | `npm test` rerun on 2026-12-16 |
| Docker/Kong build | (Laptop C - ThinkPad A16) | Screenshot set |
| Host-IP reachability | Passed on 2026-12-17 (Laptop C - ThinkPad A16) | Screenshot set |
| Separate-machine proof | Passed on 2026-12-17 (Laptop C - ThinkPad A16) | Screenshot set |

| ID | Check | Command / action | Expected result | Evidence | Screenshot | Status |
|---|---|---|---|---|---|---|
| KA-01 | Adapter clean install | `npm ci` in clean copy | No lockfile drift or install error | Console log | — | Passed — fresh repo |
| KA-02 | Adapter unit suite | `npm test` | 162/162 pass | Test log | — | Passed — rerun 2026-12-16 |
| KA-03 | Docker build | `docker compose build adapter kong` | Images build | Docker log | — | Pending |
| KA-04 | Container status | `docker compose ps` | Kong, Adapter, Redis healthy | `docker ps` screenshot | `KA-04-containers-healthy.png` | Passed  on 2026-12-17 (Laptop C - ThinkPad A16) |
| KA-05 | Kong health | `GET /health` | HTTP 200 | HTTP log | `KA-16-kong-routing.ppng` | Passed  on 2026-12-17 (Laptop C - ThinkPad A16) |
| KA-06 | JWT denial | Missing/malformed JWT | 401 authentication envelope | HTTP log | — | Passed — isolated |
| KA-07 | Role denial | Forbidden role | 403 forbidden envelope | HTTP log | — | Passed — isolated |
| KA-08 | Route parity | Compare Kong template and Adapter routes | Approved routes/JWT/rate limits match | Parity log | — | Passed — bounded |
| KA-09 | Adapter-to-Frappe | Login, menu, order, payment paths | Approved operations reach Frappe | HTTP log | — | Passed — isolated |
| KA-10 | Host-IP reachability | Bind `0.0.0.0`, call host IP | Kong and Frappe frontend return 200 | External evidence JSON | — | Passed on 2026-12-17 (Laptop C - ThinkPad |
| KA-11 | Separate-machine reachability | Run remote script from second laptop | Hostname/IP and both URLs prove separate client | Remote evidence JSON | `KA-11-separate-machine-reachability.jpg` | Passed on 2026-12-17 (Laptop A - Acer Lite 15)|
| KA-12 | Clean-machine install | Install from fresh repository | Docker and component start successfully | 12 screenshot set | `KA-12-04-firewall-rule.png` + `KA-12-03-docker-version.png` + `KA-12-02-port-checking.png` + `KA-12-01-existing-containers.png` | Passed on 2026-12-17 (Laptop C - ThinkPad A16) |
| KA-13 | Service logs | `docker compose logs --no-color` | No fatal errors; request IDs visible | Log capture | `KA-13-final-logs.png` | Passed on 2026-12-17 (Laptop C - ThinkPad A16) |
| KA-14 | ERPNext service identity | `.\scripts\infra\up-frappe.ps1` → `crispy_haven.service_identity.provision_service_identity`, then `crispy_haven.service_identity.assert_service_identity` | Exactly one System User `shared-live-adapter@example.test` with exactly the role `Crispy Haven Adapter Service`; the `api_key` reads back as provisioned; the secret is stored in `__Auth` with `encrypted = 1`; the report contains **no** secret value | Redacted provisioning report + `__Auth` check output | — | Passed |
| KA-15 | Adapter → ERPNext authentication | `.\scripts\infra\up-application.ps1` (final stage) and `.\scripts\infra\verify-deployment.ps1` → the Adapter's `GET /ready` | `/ready` returns 200: Redis `PING` succeeds **and** an authenticated `frappe.ping` against ERPNext succeeds | `/ready` response body | `KA-15-adapter-ready.png` | Passed  on 2026-12-17 (Laptop C - ThinkPad A16) |
| KA-16 | Kong routing | `GET http://127.0.0.1:8003/health` and `GET http://127.0.0.1:8003/api/v1/status` | Both return HTTP 200 through Kong | HTTP log | `KA-16-kong-routing` | Passed on 2026-12-17 (Laptop C - ThinkPad A16) — `/health` 200 in infrastructure-only mode; `/api/v1/status` 200 with the business APIs enabled, 503 with them disabled |
| KA-17 | Shared environment file | `.\scripts\infra\validate-env.ps1 -Scope Application` | Every variable the application stack needs is present, is not a placeholder, and is long enough; **no** secret value is printed | Validate output (redacted) | — | Passed |
| KA-18 | Compose project boundary | `docker compose --project-name crispy-haven-application ps` and `docker compose --project-name crispy-haven-frappe ps` | Two independent projects; the application stack is on `crispy-haven-dev-integration` alongside the Frappe backend | `docker ps` output | — | Passed |
| KA-19 | Application stack deploys without ERPNext | On a machine with **no** Frappe stack: `.\scripts\infra\up-application.ps1` | Kong, Adapter and Redis start and report healthy; the final ERPNext check is reported as **DEFERRED** and the script exits 0; no business API is claimed to be working | Deployment output | `KA-19-infrastructure-only-deploy.png` | Passed on 2026-12-17 (Laptop C - ThinkPad A16) — deployed with the Frappe stack stopped, ERPNext reported DEFERRED, stack healthy |
| KA-20 | Infrastructure-only 503 assertion | `.\scripts\infra\verify-deployment.ps1 -Scope Application` with `CH_INFRASTRUCTURE_ONLY=true` | `GET /api/v1/status` through Kong returns HTTP **503** and a body containing "disabled"; the check **passes** on that 503 instead of failing | Verify output | `KA-12-infrastructure-only-5003.png` | Passed on 2026-12-17 (Laptop C - ThinkPad A16) — 503 with `{"error":{"code":"DEPENDENCY_UNAVAILABLE","message":"Business workflows are disabled in infrastructure-only mode."}}` |
| KA-21 | Extra CORS origins | Set `CH_ALLOWED_ORIGINS=http://<laptop-A-IP>:5184` in `.env`, then `.\scripts\infra\import-kong-config.ps1` | The rendered Kong configuration contains the extra origin; a second run with the same value does **not** create a duplicate route, and a run after changing the value **re-imports** the route | Kong config output | — | Partly verified — the duplicate import is skipped on a rerun; the extra-origin re-import needs the second laptop |
| KA-22 | Remote ERPNext host | Set `ERPNEXT_URL=http://<frappe-machine>:8081`, `ERPNEXT_FRONTEND_URL=http://<frappe-machine>:8081`, `APPROVED_IMAGE_PROXY_HOSTNAMES=<frappe-machine>` and `APPROVED_IMAGE_PROXY_PORTS=80,443,8080,8081`, then `.\scripts\infra\up-application.ps1` with `CH_INFRASTRUCTURE_ONLY=false` | The Adapter starts (the image-proxy allowlist now contains the host and the port), authenticates against the remote ERPNext and `/ready` returns 200 | `/ready` response body | KA-22-live-remote-deploy.png` | Passed on 2026-12-17 (Laptop C - ThinkPad A16) |
| KA-23 | Stack-scoped verification | `.\scripts\infra\verify-deployment.ps1 -Scope Application` | Only the Kong/Adapter checks run; the Frappe bench checks are skipped | Verify output | `KA-23-app-verification.png` | Passed on 2026-12-17 (Laptop C - ThinkPad A16) |
| KA-24 | Deploy order independence | Deploy the application stack **first** on a clean state, then the Frappe stack, then the application stack again | Each deployment succeeds in either order; no stage requires the other stack to exist first | Deployment logs (both orders) | — | Passed — application first (DEFERRED), then Frappe, then application again (authenticated), then a full `deploy.ps1` rerun |
| KA-25 | Image-proxy port allowlist | The Adapter refuses `ERPNEXT_FRONTEND_URL` on a port that is not in `APPROVED_IMAGE_PROXY_PORTS`; the Frappe frontend publishes on 8081 | The default allowlist is 80, 443, 8080; a split deployment adds 8081; a URL on a port outside the allowlist is rejected | Adapter start-up log + `npm test` | — | Passed — suite rerun 162/162 on 2026-12-16 |
| KA-26 | Kong route list is derived from the configuration | `.\scripts\infra\import-kong-config.ps1` on a machine where the Kong database already holds the routes | The script compares the routes in the database with the routes **declared in the configuration file**, so a complete configuration is not misreported as a partial one and the duplicate import is skipped | Import output | — | Passed — 25 declared routes matched the 25 routes in the database; "Kong route configuration is already present; skipping duplicate database import." |
| KA-27 | Application-first deployment | `deploy.ps1 -ApplicationFirst` or component scripts | Infrastructure-only Kong/Adapter starts first, ERPNext starts second, and the application stack is rechecked after credential integration | Deployment output | — | Implemented; live clean-state execution pending |
| KA-28 | Adapter CORS configuration | `CH_ALLOWED_ORIGINS` with the four frontends on a remote laptop | Kong and the Adapter accept only the configured origins plus the documented loopback origins | Unit/config + HTTP evidence | — | Automated parsing added; physical-origin verification pending |

## 2026-12-18 remediation verification

- Adapter Node suite: **169/169 passed** after dependency installation (`npm ci` followed by `npm test`). This is a local Adapter test suite; its ERPNext responses are mocked.
- Live Kong Admin API inspection confirmed the existing payment routes and the missing status route. Only `demo-payment-status` was added, with GET/OPTIONS, the expected regex path, `strip_path=false`, and a route-scoped 60/minute local rate limit.
- Safe no-capability status probe returned the Adapter's `401 INVALID_CAPABILITY` response through Kong. This proves route matching only; it does not prove E-Wallet QR generation, callback/result submission, polling with a valid capability, or payment success.
- The Adapter API key hash matched the stored API key on `shared-live-adapter@example.test`; a read-only ERPNext Item request succeeded. Credential values were not displayed.
- No live payment, new order, or expiry job was run. The Frappe source fix is not deployed because the application Compose environment has required secret variables resolving as empty.

## How to run verification

Run against the integrated development environment on the dev machine: the
dockerized Frappe/ERPNext stack (`scripts/infra/up-frappe.ps1`, project
`crispy-haven-frappe`) and this dockerized Kong + Adapter stack
(`scripts/infra/up-application.ps1`, project `crispy-haven-application`). The
two stacks are independent Compose projects; never run these checks against a
shared or live service.

```powershell
Set-Location C:\web\crispy-haven-restaurant

.\scripts\infra\verify-submodules.ps1 -Init     # once per clone
.\scripts\infra\new-dev-env.ps1                 # once per machine
.\scripts\infra\validate-env.ps1 -Scope All
.\scripts\infra\up-frappe.ps1                   # provisions the service identity
.\scripts\infra\up-application.ps1              # starts Kong + Adapter and verifies ERPNext auth
Invoke-RestMethod http://127.0.0.1:8003/health   # expect HTTP 200
cd dev-backend\adapter; npm ci; npm test         # adapter suite, 162/162
cd ..\..; .\scripts\infra\test-infrastructure.ps1 # after both stacks are healthy
.\scripts\infra\verify-deployment.ps1 -CheckDuplicates
```
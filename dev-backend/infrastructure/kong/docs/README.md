# Kong + Adapter Component

This component is the **dockerized Kong API gateway + Node Adapter**
deployment. It is separate from the dockerized Frappe/ERPNext/custom-app
deployment (`dev-backend/infrastructure/erpnext`): both read the same root
`.env`, but they run as independent Compose projects.

Kong routes `/api/v1` requests to the Adapter, while the Adapter authenticates
users, binds Frappe sessions, and delegates approved operations to the custom
Frappe app.

| | |
|---|---|
| Compose project | `crispy-haven-application` |
| Compose file | `dev-backend/infrastructure/compose/application.yaml` |
| Proxy URL | `http://127.0.0.1:8003` |
| Kong admin API | `http://127.0.0.1:8004` |
| Route configuration | `dev-backend/infrastructure/kong/kong.local.yml`, imported by `scripts/infra/import-kong-config.ps1` |
| Shared network | `crispy-haven-dev-integration` (external, shared with the Frappe stack) |

## The two Compose project boundaries

The Frappe stack is deployed by `scripts/infra/up-frappe.ps1` and the Kong +
Adapter stack by `scripts/infra/up-application.ps1`. They are **separate
deployments**:

| | Frappe stack | Kong + Adapter stack |
|---|---|---|
| Script | `scripts/infra/up-frappe.ps1` | `scripts/infra/up-application.ps1` |
| Compose project | `crispy-haven-frappe` | `crispy-haven-application` |
| Compose files | `dev-backend/infrastructure/frappe/frappe_docker/compose.yaml` + `overrides/compose.mariadb.yaml` + `overrides/compose.redis.yaml` + `dev-backend/infrastructure/compose/frappe.override.yaml` | `dev-backend/infrastructure/compose/application.yaml` |
| Stop | `scripts/infra/down-frappe.ps1` | `scripts/infra/down-application.ps1` |
| Host port | `8081` | `8003` (proxy), `8004` (admin) |

Both stacks load the **same root `.env`** with `--env-file .env`, so the
shared variables (`ERPNEXT_SITE`, `ERPNEXT_URL`, `ERPNEXT_FRONTEND_URL`,
`ERPNEXT_API_KEY`, `ERPNEXT_API_SECRET`, `JWT_SECRET`, `JWT_ISSUER`,
`JWT_KEY`) mean the same thing in both. The stacks are connected by the
external Docker network `crispy-haven-dev-integration`, created by
`scripts/infra/ensure-integration-network.ps1` and declared `external: true`
in `application.yaml`. The Frappe backend joins it with the alias
`frappe-backend`.

Either stack can be started or stopped without rebuilding the other.

## Install and deploy (integrated dev environment)

Prerequisites: Git, Node.js/npm, Docker Desktop/Engine, Docker Compose v2,
PowerShell.

All commands run from the **repository root**
(`C:\web\crispy-haven-restaurant`).

**This stack installs and deploys on its own.** It does not need the Frappe
stack to be present, and it may be deployed before or after it. The
deployment script is `up-application.ps1`; `deploy.ps1` runs it as the last
step of a same-machine deployment.

```powershell
Set-Location C:\web\crispy-haven-restaurant

# 1. Create the ignored root .env (skip if it already exists).
.\scripts\infra\new-dev-env.ps1

# 2. Validate the variables this stack needs, before any container starts.
.\scripts\infra\validate-env.ps1 -Scope Application

# 3. Start Kong + Adapter, import the routes, and verify ERPNext auth.
.\scripts\infra\up-application.ps1

# 4. Verify this stack end to end.
.\scripts\infra\verify-deployment.ps1 -Scope Application

Invoke-RestMethod http://127.0.0.1:8003/health   # expect HTTP 200
```

The repository submodules are **not** needed by this stack. They are only
required to build the Frappe image.

`up-application.ps1` runs five stages and stops at the first failure:

1. validate the environment (scope `Application`);
2. ensure the shared integration network exists;
3. `docker compose up -d --build`, then wait for `kong-migrations` to exit `0`
   and for `kong-database`, `operational-redis`, `kong` and `adapter` to
   become healthy;
4. import the Kong route configuration;
5. **verify that the Adapter can authenticate against ERPNext** before the
   business APIs are considered usable.

The `down-application.ps1` script runs `docker compose down` **without** `-v`,
so the Kong database and Redis volumes are preserved.

### Infrastructure-only mode, and why the stack deploys without ERPNext

`CH_INFRASTRUCTURE_ONLY` in the root `.env` decides whether the business
workflows are live.

| `CH_INFRASTRUCTURE_ONLY` | Adapter behaviour | Deployment behaviour |
|---|---|---|
| `true` (the default) | Every `/api/v1` business route answers `503` with "Business workflows are disabled in infrastructure-only mode." `/health` and `/ready` still exist. | The ERPNext check in stage 5 is **advisory**. If ERPNext is unreachable the script prints `DEFERRED` with the remaining steps and the deployment **succeeds**. |
| `false` | The business workflows are delegated to `crispy_haven`. | The ERPNext check in stage 5 is **mandatory**. If the Adapter cannot authenticate, the script prints the Adapter logs and the deployment **fails**. |

This is what makes the two stacks independent. The application stack can be
deployed first, on a machine that will never run Frappe, and it stays healthy
while the business APIs are disabled. Turning them on is a separate, explicit
step that can only succeed once ERPNext is reachable and the credentials
match.

`verify-deployment.ps1` follows the same rule: with the business APIs
disabled it *asserts* that `/api/v1/status` answers `503` and reports that the
workflows are disabled, rather than treating the `503` as a failure.

### Deployment-order and cross-machine variants

Run `up-application.ps1` first in infrastructure-only mode, then deploy
ERPNext, copy the matching API credential pair, set
`CH_INFRASTRUCTURE_ONLY=false`, and rerun `up-application.ps1`. The reverse
ERPNext-first sequence uses the same component scripts. The convenience
`deploy.ps1 -ApplicationFirst` switch performs that sequence only when the
environment is already in infrastructure-only mode.

On separate machines, never use `frappe-backend` or `frappe-frontend` in
`ERPNEXT_URL` or `ERPNEXT_FRONTEND_URL`. Use the Frappe machine's routable
IP/hostname and published port 8081, add that host/port to the image proxy
allowlists, publish Kong port 8003 only if the frontend machine needs direct
access, keep Kong admin port 8004 loopback-only, and copy matching ERPNext
credentials with `import-erpnext-api-credentials.ps1`.

### This stack on the demo laptops

#### Topology A — two laptops (the December 19 default)

Laptop **B** hosts both Docker stacks. Laptop **A** runs the four standalone
apps and reaches this stack over the hotspot, so the Kong proxy has to be
published on the network.

On **laptop B**, in the root `.env`:

```ini
KONG_PROXY_BIND_ADDRESS=0.0.0.0
KONG_ADMIN_BIND_ADDRESS=127.0.0.1
```

The Kong **admin** API (`8004`) must stay on loopback — it must never be
exposed to the network.

As administrator, allow the port through the firewall:

```powershell
New-NetFirewallRule -DisplayName "Crispy Haven demo ports" -Direction Inbound `
  -Protocol TCP -LocalPort 8003,8081 -Action Allow -Profile Private
```

Then deploy and verify on laptop B:

```powershell
.\scripts\infra\up-application.ps1
.\scripts\infra\verify-deployment.ps1 -Scope Application
```

On **laptop A**, each app's `.env` must point at laptop B:

```ini
KONG_URL=http://<laptop-B-IP>:8003
VITE_API_BASE=/api/v1
```

Optionally tell Kong which browser origins it may accept, so a browser that
talks to Kong directly is not rejected. Add laptop A's four app origins to
laptop B's root `.env`:

```ini
CH_ALLOWED_ORIGINS=http://<laptop-A-IP>:5183,http://<laptop-A-IP>:5184,http://<laptop-A-IP>:5185,http://<laptop-A-IP>:5186
```

Re-run `up-application.ps1` after changing it — the Kong configuration is
re-imported when the origins differ from the imported ones.

#### Topology B — three laptops (this stack on its own machine)

Laptop **C** runs only this stack; laptop **B** runs the Frappe stack.

**The Docker service names do not work across machines.** The
`crispy-haven-dev-integration` network is local to one machine, so
`frappe-backend` and `frappe-frontend` do not resolve on laptop C. In laptop
C's root `.env`, use laptop B's address instead:

```ini
ERPNEXT_URL=http://<laptop-B-IP>:8081
ERPNEXT_FRONTEND_URL=http://<laptop-B-IP>:8081
APPROVED_IMAGE_PROXY_HOSTNAMES=<laptop-B-IP>
APPROVED_IMAGE_PROXY_PORTS=80,443,8080,8081
```

The address must also be listed in `APPROVED_IMAGE_PROXY_HOSTNAMES` or the
Adapter refuses to start, because that list is what restricts the image
proxy to known hosts. The port has to be listed in `APPROVED_IMAGE_PROXY_PORTS`
as well: the Frappe frontend publishes on 8081, and only 80, 443 and 8080 are
allowed by default. Without the port the Adapter container exits with
`Invalid ERPNEXT_FRONTEND_URL: http://<laptop-B-IP>:8081` and restarts in a
loop.

**The ERPNext API credentials must be identical on both machines.** The Frappe
stack provisions them onto the service identity user from laptop B's `.env`;
the Adapter on laptop C sends the pair from laptop C's `.env`. Copy them from
laptop B's `.env` file — never through a chat message, a screenshot or the
command line:

```powershell
# On laptop C, with laptop B's .env copied over as a file:
.\scripts\infra\import-erpnext-api-credentials.ps1 -FromEnvFile "<path-to-laptop-B-.env>"
```

The script reads the two credentials from the file, writes them into laptop
C's `.env`, and reports only their lengths.

Deploy on laptop C. This works whether or not laptop B is up yet:

```powershell
.\scripts\infra\up-application.ps1
```

While `CH_INFRASTRUCTURE_ONLY=true` the ERPNext check is advisory, so the
script reports `DEFERRED` and the deployment succeeds. Once laptop B is up and
reachable, enable the business APIs in laptop C's root `.env`:

```ini
CH_INFRASTRUCTURE_ONLY=false
```

and re-run `up-application.ps1`. This time the ERPNext check is mandatory and
proves that the credentials were copied correctly.

Verify this stack on its own:

```powershell
.\scripts\infra\verify-deployment.ps1 -Scope Application
```

## ERPNext integration credentials

The Adapter authenticates to ERPNext as a **service identity**, not as a human
staff user.

| Item | Value |
|---|---|
| User | `shared-live-adapter@example.test` (System User) |
| Role | `Crispy Haven Adapter Service` |
| Credentials | `ERPNEXT_API_KEY` / `ERPNEXT_API_SECRET` in the root `.env` |
| Where they are provisioned | `scripts/infra/up-frappe.ps1` → `crispy_haven.service_identity.provision_service_identity` |

How the credentials flow:

1. `new-dev-env.ps1` generates a unique `ERPNEXT_API_KEY` and
   `ERPNEXT_API_SECRET` and writes them to the root `.env`. They are never
   printed by any script.
2. `dev-backend/infrastructure/compose/frappe.override.yaml` passes both
   variables into the Frappe `backend` container's **environment**, so
   `bench execute` can read them from the container environment — never from a
   command line, and never from the host shell history.
3. `provision_service_identity` creates the role and its `Custom DocPerm`
   grants, creates or reuses the System User, assigns **exactly** the service
   role (any unrelated pre-existing role is reported and removed so the
   authorization surface is deterministic), and applies the key and secret.
4. Frappe encrypts the `api_secret` Password field into `__Auth` with
   `encrypted = 1`. The plaintext never reaches the database in the clear.
5. The provisioning function then **reads the credential back** and verifies
   that the intended user carries the intended `api_key` and that an
   encrypted secret exists for it. The report is redacted: it shows the user,
   the role, the doctype count and a truncated key prefix — never the secret.
6. `application.yaml` passes the same two variables into the `adapter`
   container, which sends them as `Authorization: token <key>:<secret>` with
   the `X-Frappe-Site-Name` header.

**The business APIs are only enabled after this has been validated.**
`up-application.ps1` proves it by calling the Adapter's `/ready` endpoint,
which performs an authenticated `frappe.ping` against ERPNext (as well as a
Redis `PING`). While the business APIs are disabled that check is advisory; as
soon as `CH_INFRASTRUCTURE_ONLY=false` it is mandatory and a failure stops the
deployment.

### Rotating the credentials after accidental exposure

```powershell
Set-Location C:\web\crispy-haven-restaurant
.\scripts\infra\rotate-erpnext-api-credentials.ps1
```

This generates a new pair with the .NET cryptographic RNG, rewrites only the
two lines in the root `.env`, recreates the Frappe backend container so it
picks up the new values, re-provisions the credentials on the site, and
recreates the Adapter container. No value is printed.

## Docker-only hostnames vs. host-run processes

The Adapter's ERPNext hostname depends on **where the Adapter runs**:

| Where the Adapter runs | `ERPNEXT_URL` / `ERPNEXT_FRONTEND_URL` |
|---|---|
| In Docker (the deployed topology) | `http://frappe-backend:8000` |
| Directly on Windows (`npm start` in `dev-backend/adapter`) | `http://localhost:8081` |

`frappe-backend` is a Docker DNS name. It resolves **only** for containers on
the `crispy-haven-dev-integration` network. A Node process started directly
from Windows is not on that network and cannot resolve it — that is why a
host-run Adapter fails with `ENOTFOUND frappe-backend`.

**Do not rename the Docker service to make a host-run process work.** Set the
host-run value in the Adapter's own environment instead. The deployed topology
keeps the Docker-internal hostname, which is what the Compose wiring and the
Kong route configuration expect.

## Adapter local development (without Docker)

```powershell
cd dev-backend\adapter
npm ci
npm test        # node --import ./adapter-test-env.js --test
npm start       # node server.js
```

Use a generated `.env` with no committed secrets, and point
`ERPNEXT_URL` / `ERPNEXT_FRONTEND_URL` at `http://localhost:8081`. The
shared-live bind address is configurable; the default remains loopback.

## Verify

```powershell
.\scripts\infra\verify-deployment.ps1 -CheckDuplicates
```

Use [TESTING.md](TESTING.md) for the matrix and screenshot checklist.

## E-Wallet status route — additive live reconciliation (2026-12-18)

The Adapter registers `GET /api/v1/demo/payment-attempts/:attemptId/status`. The declarative Kong route is `demo-payment-status` in `dev-backend/infrastructure/kong/kong.local.yml`:

- Service: `crispy-haven-api` (Adapter, internal port 3000).
- Path: `~/api/v1/demo/payment-attempts/[^/]+/status$`.
- Methods: `GET`, `OPTIONS`.
- `strip_path=false`.
- Route-scoped `rate-limiting`: 60 requests/minute, `policy=local`.

The live Kong PostgreSQL database was missing this route. On 2026-12-18 only the missing route and its route-scoped rate-limit plugin were added through the loopback-only Admin API. Existing routes and plugins were not replaced. A non-mutating GET with a synthetic attempt identifier and no capability returned the Adapter's expected `401 INVALID_CAPABILITY`, confirming route matching without creating or looking up a payment attempt. No payment was initiated.

### Safe reconciliation procedure

1. Confirm the exact Compose project is `crispy-haven-application` and the Compose file is `dev-backend/infrastructure/compose/application.yaml`.
2. Read the Kong Admin API route list on loopback and check both the route name and matching regex path. If it already exists, verify its service, methods, path, strip setting, and plugin instead of creating a duplicate.
3. If absent, POST only the route to `/services/crispy-haven-api/routes`; then POST only the rate-limiting plugin to `/routes/{route-id}/plugins`.
4. Re-read the route, service and plugin; then issue a safe no-capability GET probe. Expect the Adapter capability-denial response, not a Kong 404.
5. Confirm the pre-existing payment routes are still present.

Do **not** rerun `scripts/infra/import-kong-config.ps1` against a partial live database: its safety guard intentionally refuses partial route sets. Do not delete routes or replace the full Kong configuration to repair one missing route. Keep the Admin API bound to loopback and never publish port 8004.

# Crispy Haven Restaurant

Crispy Haven is a restaurant system with four operational frontend apps, a restricted local Admin Console, and Dockerized backend services.

## System Architecture

The Mermaid flow below is rendered directly by GitHub and Mermaid-enabled Markdown viewers. It shows the frontend-to-gateway-to-backend request path and the distinct data stores. The matching editable source is [docs/architecture-diagram.mmd](docs/architecture-diagram.mmd); the Word-ready vector and raster exports are [SVG](docs/architecture-diagram.svg) and [PNG](docs/architecture-diagram.png).

```mermaid
flowchart LR
  subgraph A["Laptop A - Browser applications"]
    K["Customer Kiosk"]
    C["Cashier POS"]
    D["Kitchen Display System"]
    S["Order Status Board"]
    V["Vite same-origin /api proxy"]
    K --> V
    C --> V
    D --> V
    S --> V
  end
  subgraph G["Crispy Haven gateway - crispy-haven-application"]
    KG["Kong CE 3.6 - proxy :8003"]
    AD["Node / Express Adapter - internal :3000"]
    PG[("PostgreSQL - Kong routes and plugins")]
    RL[("Redis - Adapter operational locks")]
    KG --> AD
    KG --- PG
    AD --- RL
  end
  subgraph B["Crispy Haven business backend - crispy-haven-frappe"]
    FE["Frappe web / API"]
    APP["Crispy Haven custom app"]
    ERP["ERPNext business documents"]
    MDB[("MariaDB - authoritative business data")]
    RC[("Redis - Frappe cache")]
    RQ[("Redis - background job queue")]
    SCH["Scheduler"]
    WK["Background workers"]
    FE --> APP
    APP --> ERP
    ERP --> MDB
    FE --> RC
    SCH --> RQ
    RQ --> WK
    WK --> APP
  end
  subgraph PAY["Isolated payment demonstration"]
    CARD["Simulated Card outcome"]
    EW["E-Wallet QR / status polling"]
    CAP["Per-attempt capability"]
    CARD --> APP
    EW --> CAP
    CAP --> APP
  end
  subgraph AUTH["Authentication and authorization boundaries"]
    JWT["Staff JWT - browser to Kong"]
    SESS["Frappe staff session - cashier / kitchen actions"]
    SVC["Adapter service API credential - server only"]
    RES["Internal reservation-release helper"]
    SRE[("Stock Reservation Entry")]
    JWT --> KG
    SESS --> APP
    SVC --> APP
    APP --> RES
    RES -->|"scoped ignore_permissions"| SRE
    SRE --> ERP
  end
  V -->|"HTTPS /api/v1"| KG
  AD -->|"server-to-server API"| FE
  APP -->|"Sales Orders, Payment Entries, stock"| ERP
  APP -->|"isolated demo settings + server-side outcome"| PAY
```

### Business, inventory, and payment lifecycle

This second flow shows the business transaction path, including the authoritative ERPNext documents, inventory reservation and issue, purchase replenishment, Cashier payment, isolated Card/E-Wallet demonstration, and unpaid-order expiry. The editable source is [docs/business-inventory-payment-flow.mmd](docs/business-inventory-payment-flow.mmd).

```mermaid
flowchart TB
  subgraph ORDER["1. Order capture and reservation"]
    K["Customer Kiosk"] -->|"Order + idempotency reference"| G["Kong Gateway"]
    G --> A["Node / Express Adapter"]
    A --> F["Frappe + Crispy Haven app"]
    F --> SO["ERPNext Sales Order"]
    SO -->|"Submit with reserve_stock"| SRE["Stock Reservation Entry"]
    SO --> DB[("MariaDB — authoritative business records")]
    SRE --> DB
  end
  subgraph PAY["2. Cashier and payment"]
    C["Cashier POS"] -->|"Cashier session + order"| G
    F -->|"Cash payment"| PE["ERPNext Payment Entry"]
    F -->|"Isolated demo only"| PA["Payment Attempt"]
    PA --> CARD["Simulated Card outcome"]
    PA --> QR["E-Wallet QR + per-attempt capability"]
    QR --> POLL["Status polling through Kong"]
    PE --> DB
    PA --> DB
  end
  subgraph KITCHEN["3. Kitchen, inventory issue, and fulfilment"]
    KDS["Kitchen Display System"] -->|"Accept / checklist / reject"| G
    F -->|"Accept paid order"| RELEASE["Release this order's reservation"]
    RELEASE --> MI["ERPNext Material Issue"]
    MI --> BIN["Warehouse stock decreases"]
    BIN --> DB
    F --> SI["ERPNext Sales Invoice"]
    SI --> DB
    F --> BOARD["Order Status Board"]
    F --> C
  end
  subgraph REPLENISH["4. Inventory replenishment"]
    SUP["Supplier / purchasing"] --> PR["ERPNext Purchase Receipt"]
    PR --> WH["Warehouse on-hand stock increases"]
    WH --> DB
    WH -->|"Available quantity"| SO
  end
  subgraph EXPIRY["5. Unpaid expiry and cancellation"]
    SCH["Frappe Scheduler — every minute"] --> Q["Redis job queue"]
    Q --> W["Background worker"]
    W --> F
    F -->|"10-minute unpaid TTL"| EX["Expiry / void / rejection workflow"]
    EX --> RH["Scoped internal reservation-release helper"]
    RH --> SRE
    EX -->|"Cancel eligible Sales Order"| SO
  end
  style DB fill:#eef2ff,stroke:#4f46e5,stroke-width:2px
  style F fill:#ecfdf5,stroke:#059669,stroke-width:2px
  style RH fill:#fff7ed,stroke:#c2410c,stroke-width:2px
  style PA fill:#fdf2f8,stroke:#be185d,stroke-width:2px
```

**Business-data authority:** ERPNext documents persisted in MariaDB are the source of truth. The Adapter routes and coordinates API operations; it is not a parallel order, payment, or inventory ledger. Cash payment uses ERPNext Payment Entry. Card/E-Wallet are simulated only in the isolated demonstration environment. Inventory is reserved at Sales Order submission, issued through a standard Material Issue when Kitchen accepts, and replenished through standard Purchase Receipts.

**Availability:** this is the intended topology, not a live-status indicator. If Laptop C or the Crispy Haven Kong/Adapter stack is offline, the frontends cannot reach ERPNext through Kong. Laptop C is shared hardware; other users' containers and workspaces are outside this project's scope.

## Components

| Component | Location | Owner |
|---|---|---|
| Kong + Adapter | `dev-backend/infrastructure/kong`, `dev-backend/adapter` | Jay Mark Cama |
| ERPNext custom app | `dev-backend/infrastructure/erpnext/custom_apps/crispy_haven` | Aaron Aldrick Balansag |
| Cashier | `apps/cashier` | Ana Christshabelle Soriano |
| Kiosk | `apps/kiosk` | Kaizen Macaraeg |
| KDS | `apps/kds` | Grecko Casilang |
| Status Board | `apps/status-board` | Christian Dwayne Caubat |
| Restricted Admin Console | `apps/admin-console` | Designated Application Admin |

## Remediation and live-readiness status — 2026-12-18

Detailed operational evidence and safe deployment/reconciliation steps: [docs/OPERATIONS-REMEDIATION.md](docs/OPERATIONS-REMEDIATION.md).

**GitHub source repository:** [reshmaretu/crispy-haven-restaurant](https://github.com/reshmaretu/crispy-haven-restaurant). Repository visibility is currently private; any public-visibility change remains pending.

### Cash / Stock Reservation Entry boundary

The custom app uses `_cancel_active_order_stock_reservations()` to select active reservations for the target Sales Order and `_cancel_order_stock_reservations()` to cancel them. The `ignore_permissions` flag is scoped to each reservation document and restored immediately. Cashier and Kitchen Staff are not granted direct Stock Reservation Entry write/create/submit/cancel/delete permissions. The helper is now used before expiry, cashier void, kitchen rejection without an advance, and order modification. Kitchen rejection with an advance retains its existing reconciliation path. Scheduled expiry now uses a per-order savepoint and rolls back the candidate before logging/re-raising an exception. The existing Adapter Service role permissions were not changed and require a separate least-privilege review.

### Isolated payment demonstration

Only the isolated Frappe site `site1.local` in Compose project `crispy-haven-frappe` is configured for demo payments:
- `crispy_haven_demo_mode=true`
- `crispy_haven_demo_environment=isolated`
- `crispy_haven_demo_payment_scenario=success`
- `crispy_haven_demo_adapter_user=shared-live-adapter@example.test`
- A cryptographically random 64-byte capability secret is stored in the site configuration; its value is never printed, committed, or exposed to the frontend.

The Adapter API key was matched to the service user's stored API key without displaying either credential, and a read-only ERPNext Item request succeeded. No Cash, Card, or E-Wallet payment was initiated. Successful live payment processing is not claimed.

### Kong E-Wallet status route

The live Kong database now has the additive `demo-payment-status` GET/OPTIONS route at `~/api/v1/demo/payment-attempts/[^/]+/status$`, `strip_path=false`, upstream `crispy-haven-api` at Adapter port 3000, with a route-scoped local limit of 60 requests/minute. A non-mutating probe reached the Adapter and returned its expected capability-denial response. The route is also declared in `dev-backend/infrastructure/kong/kong.local.yml`. Do not rerun the full Kong import script against a partial live database; reconcile this route additively.

### Unpaid-order scheduler

The expiry method imports and its one-minute Scheduled Job Type remains registered. Its last execution was unrecorded and dispatch/worker execution remains unverified. Three overdue submitted orders were identified without processing them. The Frappe scheduler container is currently intentionally stopped to prevent automatic expiry/catch-up while overdue unpaid orders are reviewed. Do not restart it or manually invoke the expiry job until the protected order and other overdue orders have been deliberately reviewed.

### Deployment and verification gate

The current Frappe runtime reports Frappe 16.65.0, ERPNext 16.63.0, and HRMS 16.60.3. On 2026-12-18, the Adapter image was rebuilt and its container recreated; the Frappe custom image was rebuilt and the backend, frontend, queue-short, queue-long, and websocket containers were recreated. Adapter health returned HTTP 200; Frappe ping returned HTTP 200; backend and frontend health checks are healthy; all installed apps were confirmed. The deployed custom-app `api.py` SHA-256 matches the repository source. Kong remains healthy and its demo payment-status route returned the expected `401 INVALID_CAPABILITY` for a synthetic GET without a capability. Compose configuration validated using the repository-root `.env`; secret values were not displayed. No database migration, live payment, or expiry run was performed. The Frappe scheduler is intentionally stopped pending review of overdue unpaid orders.

Adapter unit tests passed 169/169. The previously completed selected M5 test set passed 101/101; that result remains valid for its selected scope. Later expanded Frappe test attempts had 1 failure plus 3 errors, then 1 setup error; a third isolated rerun has no verified final summary. Do not claim the expanded Frappe suite passed. Browser E2E, live ERPNext payment verification, and Laptop A Cashier retesting remain pending. The protected order `SAL-ORD-2026-00003` remains custom restaurant status `Awaiting Payment`, total ₱333.00, with `advance_paid=0`; its ERPNext Sales Order status is `To Deliver and Bill`. It was not used for payment, expiry, cancellation, or testing. Project-isolation disclosure: a Crispy Haven Kiosk dependency-install hook unexpectedly emitted a Byte Bistro asset path and hash-match result. The install was stopped immediately. No intentional Byte Bistro deployment, write, container, database, or restart operation was performed; the hook's asset access/check means I cannot claim Byte Bistro was never accessed. No further Byte Bistro inspection was performed.

## Development live runbook

The integrated development stack has two **independent** Docker deployments
(separate Compose projects, separate `docker compose up`/`down` lifecycles,
with machine-local root `.env` files for the services hosted on each machine):

| Stack | Compose project | Compose file(s) | Host endpoint |
|---|---|---|---|
| Frappe / ERPNext / HRMS / `crispy_haven` | `crispy-haven-frappe` | `dev-backend/infrastructure/frappe/frappe_docker/compose.yaml` + `overrides/compose.mariadb.yaml` + `overrides/compose.redis.yaml` + `dev-backend/infrastructure/compose/frappe.override.yaml` | `http://127.0.0.1:8081` |
| Kong + Adapter | `crispy-haven-application` | `dev-backend/infrastructure/compose/application.yaml` | `http://127.0.0.1:8003` (Kong admin `8004`) |

Each machine creates its own host-local external Docker network named
`crispy-haven-dev-integration` (created by
`scripts/infra/ensure-integration-network.ps1`). These are separate networks;
Docker networks do not span Laptop B and Laptop C. In Topology B the Adapter
reaches ERPNext over the private LAN using Laptop B's published Frappe frontend
URL, not through Docker DNS or a shared Docker network.

**Each stack installs and deploys on its own.** Neither stack requires the
other to be present when it is installed or deployed, and either one may be
deployed first. The two deployment scripts are therefore the unit of
installation:

| Script | Deploys | Needs the other stack? |
|---|---|---|
| `scripts/infra/up-frappe.ps1` | Frappe, ERPNext, HRMS, `crispy_haven` | No |
| `scripts/infra/up-application.ps1` | Kong and the Adapter | No |
| `scripts/infra/deploy.ps1` | Both, in order, on one machine | - |

### Deployment order

ERPNext-first remains the normal convenience sequence:

```powershell
.\scripts\infra\deploy.ps1
```

Application-first is also supported through the component script or the
convenience switch:

```powershell
.\scripts\infra\up-application.ps1
.\scripts\infra\up-frappe.ps1
.\scripts\infra\up-application.ps1
# or, after CH_INFRASTRUCTURE_ONLY=true:
.\scripts\infra\deploy.ps1 -ApplicationFirst
```

For application-first deployment, set `CH_INFRASTRUCTURE_ONLY=true` until the
Frappe site is up, then copy the matching ERPNext API credential pair to the
Adapter machine and set `CH_INFRASTRUCTURE_ONLY=false` before rerunning the
application stack. Infrastructure-only mode is not live business readiness.

`up-application.ps1` deploys successfully on a machine that never runs Frappe.
While `CH_INFRASTRUCTURE_ONLY=true` the Adapter answers `503` for every
`/api/v1` business route and does not need to reach ERPNext, so the stack
starts and stays healthy. See
[Topology B — three laptops](#topology-b--three-laptops-stacks-split-across-two-machines).

### Which machine runs what

| Machine | Crispy Haven services in the current three-machine demo | Network role |
|---|---|---|
| **Laptop A** — frontend host | Kiosk `5183`, Cashier `5184`, KDS `5185`, Status Board `5186`; restricted Admin Console `5187` bound to `127.0.0.1` only | Vite forwards same-origin `/api` requests to the Crispy Haven Kong endpoint; Admin Console is never LAN- or tunnel-exposed |
| **Laptop B** — backend host | Frappe, ERPNext, HRMS, `crispy_haven`, MariaDB, Redis cache/queue, scheduler, workers and WebSocket | Authoritative business backend; Adapter reaches Frappe over the integration network |
| **Laptop C** — shared gateway host | **Crispy Haven's** Kong + Adapter stack, PostgreSQL for Kong, and Redis operational locks | Shared Kong proxy endpoint on TCP `8003`; Adapter listens internally on `3000` |

Laptop C is borrowed/shared hardware. This row describes only the Crispy Haven Kong + Adapter deployment used by this project. Other users' containers, workspaces and services on that laptop are outside this project boundary and must remain untouched. This topology does not assert current availability: when Laptop C or its Crispy Haven stack is offline, the frontends cannot reach the Adapter or ERPNext through Kong.

The machines talk over one mobile hotspot, which is an ordinary local network:
each machine gets an address such as `192.168.43.123`. Find it on each
machine with:

```powershell
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' } |
  Select-Object IPAddress, InterfaceAlias
```

The same list is printed by the deployment scripts after they finish.

### Hostnames inside Docker vs. from the host

The two stacks are **not** the same host. Service names such as
`frappe-backend` and `crispy-haven-api-adapter` are Docker DNS names and
**only resolve inside the Docker network**:

| Consumer | ERPNext URL to use |
|---|---|
| Adapter running **in Docker** (the deployed topology) | `http://frappe-backend:8000` |
| Adapter running **directly on Windows** (`npm run dev`) | `http://localhost:8081` |

Do **not** change the Docker service hostnames to make a host-run process
work. Override the host-run value in the Adapter's own environment instead
(`ERPNEXT_URL` / `ERPNEXT_FRONTEND_URL`). A host-run Node process cannot
resolve `frappe-backend` because it is not a member of the Docker network.

The Frappe health probe is `http://127.0.0.1:8081/api/method/frappe.ping`.

The four standalone frontends proxy browser `/api` requests through Kong:

| App | URL | Directory |
|---|---|---|
| Kiosk | `http://localhost:5183` | `apps/kiosk` |
| Cashier | `http://localhost:5184` | `apps/cashier` |
| KDS | `http://localhost:5185` | `apps/kds` |
| Status Board | `http://localhost:5186` | `apps/status-board` |

### 1. One-command deployment (recommended)

`scripts/infra/deploy.ps1` is the canonical fresh-clone entry point. It runs
the whole sequence in order and aborts on the first failure:

```powershell
Set-Location C:\web\crispy-haven-restaurant
.\scripts\infra\deploy.ps1
```

It performs, in order:

1. verify the pinned submodules (`git submodule update --init --recursive`,
   then assert each submodule is at its recorded revision);
2. create the ignored root `.env` if it does not exist, then validate it;
3. build and start the Frappe stack, wait for readiness, provision the
Company and its defaults, provision the Adapter service identity, migrate,
enable and verify the Frappe scheduler, and assert the site is wizard-free;
4. seed the operational stock and master data;
5. build and start the Kong + Adapter stack and verify the Adapter can
   authenticate against ERPNext;
6. run the end-to-end verification.

Run it a second time to confirm idempotency:

```powershell
.\scripts\infra\deploy.ps1 -CheckDuplicates
```

### 2. Manual, step-by-step equivalent

The individual scripts are the same steps the entry point runs. Use them when
you need to run one stage in isolation.

```powershell
Set-Location C:\web\crispy-haven-restaurant

# a) Verify the pinned submodules (initialises them on a fresh clone).
.\scripts\infra\verify-submodules.ps1 -Init

# b) Create the ignored root .env (refuses to overwrite an existing one).
.\scripts\infra\new-dev-env.ps1

# c) Validate .env before any container starts.
.\scripts\infra\validate-env.ps1 -Scope All

# d) Build, start, provision and verify the Frappe stack.
.\scripts\infra\up-frappe.ps1

# e) Seed the operational stock and master data.
.\scripts\infra\seed-operational-catalog.ps1

# f) Start Kong + Adapter and verify ERPNext authentication.
.\scripts\infra\up-application.ps1

# g) Verify the whole deployment end to end.
.\scripts\infra\verify-deployment.ps1 -CheckDuplicates
```

The generated root `.env` is ignored and contains local secrets. Never commit
`.env`.

### 3. First browser access at port 8081

Open `http://localhost:8081`. The site is **already provisioned**: the Crispy
Haven Company, its chart of accounts, the standard price lists, the global
defaults and the warehouses all exist, and **the ERPNext setup wizard is not
shown**. You are not asked to create an Administrator account, to choose a
company, or to repeat any onboarding step.

Sign in as `Administrator` with the `SITE_ADMIN_PASSWORD` value from root
`.env`. This is the login to use when staff credentials are forgotten.

### 4. Creating staff accounts (manual, by design)

Human staff accounts are **never** created by the deployment scripts. They are
created by an administrator in the Frappe interface:

1. Open `http://localhost:8081` and sign in as `Administrator`.
2. Go to **Users** → **Add User**.
3. Enter the staff e-mail, set **Enabled** to on, and save.
4. Open the **Roles** child table on the user record and add **exactly one**
   operational role:
   - `Cashier` for the point-of-sale user;
   - `Kitchen Staff` for the kitchen-display user.
5. Save the user, then choose **Set Password** and set a password.
6. Verify the account by signing in to the Cashier app (`5184`) or the KDS app
   (`5185`) through Kong (`8003`).

**Exactly one operational role.** The Adapter maps a Frappe user to an
application role only when the user holds no role outside
`{Cashier, Kitchen Staff}` (plus the implicit `All`/`Guest` roles). A user
that also holds a privileged role is rejected by the Adapter, so the account
is created with a single operational role only.

**User Type:** Cashier and Kitchen Staff accounts may display as `Website User`;
that is expected because their custom roles do not grant ERPNext Desk access.
They sign in to their dedicated apps, not the ERPNext Desk. The Adapter service
identity is the separate `System User`.

**Never assign privileged roles to ordinary staff.** `Administrator`,
`System Manager`, `Accounts Manager` and `Stock Manager` are for the
administrator only.

### Application Admin account (separate from operational staff)

The `Crispy Haven Application Admin` role is created by the normal
`crispy_haven` install/migrate hook. It is separate from the built-in Frappe
`Administrator` identity and does not grant System Manager, ERPNext Desk, or
DocType permissions.

1. Create a separate enabled human **System User** in Frappe.
2. Assign **exactly one** role: `Crispy Haven Application Admin`. Do not add
   `Cashier`, `Kitchen Staff`, `Administrator`, or `System Manager`.
3. Set a unique strong password and enable MFA if the site's identity policy
   supports it. Do not use the built-in `Administrator` account; the Admin
   Console deliberately rejects it.
4. On the frontend host, start `apps/admin-console` with
   `npm ci` then `npm run dev`. It binds to `127.0.0.1:5187` only. Set
   `KONG_URL` to the approved Kong proxy (for example
   `http://127.0.0.1:8003` on a single machine or the private Laptop C address
   on the split topology).
5. Open `http://127.0.0.1:5187` and sign in with that designated account.

The console exposes a read-only overview. Do not change its Vite bind host to
`0.0.0.0`, publish port 5187 to the LAN, or expose the Vite dev server through
a public tunnel. Remote administration requires a separately managed private
network and HTTPS reverse proxy with access controls.

**The Adapter service identity is not a staff account.**
`shared-live-adapter@example.test` (role `Crispy Haven Adapter Service`) is an
infrastructure service identity, provisioned automatically by
`up-frappe.ps1`. It is used by the Adapter for server-to-server ERPNext calls
and must never be given to a human, and no human user should be given that
role.

### 5. Resetting a staff password

From the Frappe UI:

1. Open **Users** and find the cashier or Kitchen Staff account.
2. Open the user record and choose **Set Password**.
3. Set a new password, save, and use that account in the Cashier/KDS app.

From the backend container:

```powershell
docker compose --project-name crispy-haven-frappe `
  --project-directory C:\web\crispy-haven-restaurant `
  --env-file .env `
  -f dev-backend/infrastructure/frappe/frappe_docker/compose.yaml `
  -f dev-backend/infrastructure/frappe/frappe_docker/overrides/compose.mariadb.yaml `
  -f dev-backend/infrastructure/frappe/frappe_docker/overrides/compose.redis.yaml `
  -f dev-backend/infrastructure/compose/frappe.override.yaml `
  exec -T backend bench --site site1.local set-password <staff-email> <new-password>
```

Replace `<staff-email>` and `<new-password>` with the actual values. Do not
paste a real password into source or screenshots.

### 6. Run the four standalone apps

If an app `.env` does not already exist, copy its `.env.example` to `.env`.
The checked-in examples intentionally leave `KONG_URL` blank; set it to the
reachable Kong proxy origin for the machine layout in use (for example,
`http://127.0.0.1:8003` on a single-machine setup). Preserve any existing `.env`
so local values are not overwritten.

```powershell
if (-not (Test-Path apps\kiosk\.env)) { Copy-Item apps\kiosk\.env.example apps\kiosk\.env }
if (-not (Test-Path apps\cashier\.env)) { Copy-Item apps\cashier\.env.example apps\cashier\.env }
if (-not (Test-Path apps\kds\.env)) { Copy-Item apps\kds\.env.example apps\kds\.env }
if (-not (Test-Path apps\status-board\.env)) { Copy-Item apps\status-board\.env.example apps\status-board\.env }

Set-Location apps\kiosk; npm ci; npm run dev
Set-Location ..\cashier; npm ci; npm run dev
Set-Location ..\kds; npm ci; npm run dev
Set-Location ..\status-board; npm ci; npm run dev
```

Run each `Set-Location`/`npm run dev` pair in a separate PowerShell terminal.
The apps use fixed ports and fail instead of silently moving to another port.
The browser shows API requests against each app origin; the Vite server proxies
them to `http://localhost:8003/api`. Confirm that second hop in Kong logs; the
browser does not display it as a separate request. No browser request goes
directly to Adapter or Frappe.

The per-component install, run, test and screenshot requirements are in each
component's own `docs/TESTING.md`:
`apps/<component>/docs/TESTING.md` and
`dev-backend/infrastructure/<component>/docs/TESTING.md`.

## Verification

- Component matrices: `apps/<component>/docs/TESTING.md`
- Backend matrices: `dev-backend/infrastructure/<component>/docs/TESTING.md`
- End-to-end deployment check: `scripts/infra/verify-deployment.ps1`
- Infrastructure checks: `scripts/infra/test-infrastructure.ps1`
- Screenshot evidence: root `docs/screenshot-evidence/`, app-specific
  `apps/<component>/<component>-screens/` and
  `apps/<component>/docs/screenshot-evidence/`, and
  `dev-backend/infrastructure/<component>/docs/screenshot-evidence/`
- Project Word deliverable: `Crispy-Haven-Restaurant.docx`

## API Dictionary

Base path: `/api/v1`. Paths below are relative to this base path. The
**Audience** column identifies the intended caller; **Purpose** summarizes the
operation. Protected routes require `Authorization: Bearer <JWT>`; routes
marked **Public** do not require a staff JWT. Business API availability depends
on deployment mode.

| Method / path | Audience | Purpose |
|---|---|---|
| `POST /auth/login` | Public | Authenticate a Frappe staff account and issue a JWT. |
| `POST /auth/refresh` | Staff | Issue a replacement JWT. |
| `POST /auth/logout` | Staff | Acknowledge logout; browser clears its session. |
| `GET /menu` | Public | Read categories, products, prices, and availability. |
| `GET /menu/image/:item_code` | Public | Read an approved menu image. |
| `POST /orders` | Public / Kiosk / Cashier | Create a server-priced order; Cashier exposes this through **New order** and **Create order**. |
| `POST /offline/operations` | Optional staff | Submit an offline operation for replay. |
| `GET /orders` | Cashier | Read orders with line items and the human-readable display number shared with Kiosk and Status Board. |
| `GET /orders/:id/status-history` | Cashier | Read order status history. |
| `GET /kitchen/queue` | Kitchen Staff | Read the eligible kitchen queue. |
| `POST /orders/pay` | Cashier | Record a Cash, simulated Card, or simulated E-Wallet payment. |
| `POST /orders/:id/payment-attempts` | Cashier | Start an attempt-bound payment. |
| `GET /orders/:id/payment-attempts/:attemptId` | Cashier | Read payment-attempt state. |
| `POST /orders/:id/payment-attempts/:attemptId/qr` | Cashier | Read the simulated QR payload. |
| `POST /orders/:id/payment-attempts/:attemptId/cancel` | Cashier | Cancel a payment attempt. |
| `POST /orders/:id/payment-attempts/:attemptId/simulate-card` | Cashier | Submit a simulated Card result. |
| `GET /demo/payment-attempts/:attemptId/status` | Capability | Read only the E-Wallet attempt state; requires its capability and returns no order details. |
| `POST /demo/payment-attempts/:attemptId/result` | Capability | Submit the server-controlled E-Wallet demo result. |
| `GET /orders/:id/receipt` | Cashier | Read the committed invoice receipt, including public order/invoice numbers, items, VAT/discount, tender, and change details. |
| `GET /orders/:id/checklists` | Kitchen Staff | Read per-item checklist tasks. |
| `PATCH /orders/:id/checklists/:checklistId` | Kitchen Staff | Update a checklist task. |
| `POST /orders/:id/void` | Cashier | Void an unpaid, pre-kitchen order; Cashier requires a reason and explicit confirmation, while ERPNext enforces final eligibility. |
| `POST /orders/:id/refund` | Cashier | Perform an approved full refund. |
| `POST /orders/:id/reject` | Kitchen Staff | Reject an order still in the Received queue; KDS requires a reason and idempotency key, while ERPNext enforces final eligibility. |
| `PATCH /orders/:id` | Cashier / Kitchen Staff (operation-specific) | Cashier's **Save order changes** persists eligible unpaid-item edits before Kitchen acceptance; Kitchen uses approved lifecycle transitions. |
| `GET /status` | Public | Read the approved public status projection. |
| `GET /status/events` | Public | Read status events over SSE. |
| `GET /admin/overview` | Crispy Haven Application Admin | Read aggregate order/payment counts and a limited list of public order references. |

The Admin Console is read-only and available only to a user assigned the dedicated
`Crispy Haven Application Admin` role. The demo result endpoint is simulation
only and does not represent a real provider settlement.

### Current frontend contract coverage

| Frontend | Contracts used |
|---|---|
| Kiosk | Reads `/menu` and approved menu images; creates orders through `POST /orders`. Its offline outbox is stored in the browser and replays `POST /orders`; it does not call `/offline/operations`. |
| Cashier | Reads the menu and order queue; creates and saves eligible unpaid orders; records Cash or simulated Card/E-Wallet payments; handles attempt QR/status/cancel flows, committed receipts, eligible voids, full refunds, and handover. |
| KDS | Reads `/kitchen/queue` (which includes checklist data); updates checklist items, advances approved fulfillment stages through `PATCH /orders/:id`, and rejects Received orders through `/orders/:id/reject`. |
| Status Board | Polls the public `/status` snapshot. It currently does not use `/status/events` SSE. |
| Admin Console | Signs in through the Adapter and reads `GET /admin/overview`; access is limited to the dedicated Application Admin role and the dashboard has no mutation controls. |

These registered routes are available but do not currently have a frontend
consumer: `POST /offline/operations` (the Kiosk uses its own local outbox),
`GET /orders/:id/status-history`, `GET /orders/:id/checklists` (KDS receives
checklists in its queue payload), and `GET /status/events` (the board polls
snapshots).

## System Architecture Diagram

The following Mermaid diagram is rendered directly by GitHub and other Mermaid-enabled Markdown viewers. It is the compact, editable view of the current three-machine topology.

```mermaid
flowchart LR
  subgraph A["Laptop A — Frontend host"]
    K["Kiosk · :5183"]
    C["Cashier · :5184"]
    D["KDS · :5185"]
    S["Status Board · :5186"]
    AC["Admin Console · :5187 (localhost only)"]
    V["Vite /api proxy"]
    K --> V
    C --> V
    D --> V
    S --> V
    AC --> V
  end
  subgraph G["Laptop C — Crispy Haven gateway only"]
    KG["Kong CE 3.6 · :8003"]
    AD["Node / Express Adapter · internal :3000"]
    PG[("PostgreSQL 15 · Kong config")]
    RL[("Redis 7 · operational locks")]
    KG --> AD
    KG --- PG
    AD --- RL
  end
  subgraph B["Laptop B — ERPNext backend"]
    FR["Frappe / ERPNext / HRMS / crispy_haven"]
    WK["Scheduler · workers · WebSocket"]
    MDB[("MariaDB 11.8 · site data")]
    RC[("Redis · cache")]
    RQ[("Redis · queue")]
    FR --> MDB
    FR --> RC
    FR --> RQ
    FR --- WK
  end
  V -->|"HTTP(S) /api/v1"| KG
  AD -->|"server API · service credentials"| FR
```

![Crispy Haven system architecture](docs/architecture-diagram.png)

Editable Mermaid source: [docs/architecture-diagram.mmd](docs/architecture-diagram.mmd); SVG export: [docs/architecture-diagram.svg](docs/architecture-diagram.svg). The full component and data-store boundaries are documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Admin Console setup is in [apps/admin-console/README.md](apps/admin-console/README.md), with access-control and verification details in [docs/SECURITY-ADMIN-IMPLEMENTATION.md](docs/SECURITY-ADMIN-IMPLEMENTATION.md).

**Availability note:** this is the intended topology, not a live-status indicator. If Laptop C or the Crispy Haven Kong/Adapter stack is offline, frontend API requests cannot reach ERPNext through the gateway. Laptop C is shared hardware; other users' containers and workspaces are outside this project's scope.

The four operational browser applications and the Admin Console call `/api/v1` only. Each frontend uses its own Vite proxy from Laptop A to the Crispy Haven Kong endpoint on Laptop C; the Admin Console proxy is loopback-only. Kong routes approved requests to the Adapter, and the Adapter uses server-only credentials to read/write Frappe/ERPNext on Laptop B. The data stores are distinct: PostgreSQL
stores Kong configuration; Laptop C's Redis stores shared operational locks;
MariaDB stores ERPNext records; and Laptop B's separate Redis services provide
Frappe cache and background-job queue. See [the canonical architecture](docs/ARCHITECTURE.md).

## System Manual

1. Generate the root `.env` with `scripts/infra/new-dev-env.ps1` (or let
   `scripts/infra/deploy.ps1` create it) and validate it with
   `scripts/infra/validate-env.ps1`.
2. Deploy with `scripts/infra/deploy.ps1`, or step by step with
   `scripts/infra/up-frappe.ps1` → `scripts/infra/seed-operational-catalog.ps1`
   → `scripts/infra/up-application.ps1` → `scripts/infra/verify-deployment.ps1`.
3. Open `http://127.0.0.1:8081`. The site is already provisioned and the setup
   wizard is not shown. Use the Administrator account only for site
   configuration, staff-account creation or staff-password recovery.
4. Create each staff account manually in the Frappe interface (**Users** →
   **Add User** → enable → add exactly one operational role → **Set
   Password**). Do not give the Application Admin role to Cashier or Kitchen users.
5. For the separate read-only Admin Console, assign a designated human System
   User exactly the `Crispy Haven Application Admin` role, then run
   `apps/admin-console` on `127.0.0.1:5187` with `KONG_URL` set to the approved
   Kong proxy. The built-in Frappe `Administrator` account is not an Admin Console account.
6. Copy each operational app `.env.example` to `.env`, install dependencies, and run the
   four standalone apps on ports `5183`-`5186`.
7. Use Kiosk to create an order, Cashier to authenticate and process payment,
   KDS to complete the checklist and mark READY, and Status Board to view the
   public status projection.
8. Verify browser Network requests reach the app origin and are proxied to
   Kong `8003`; no browser request should go directly to Adapter or Frappe.
9. Run the commands in each component's `docs/TESTING.md` and retain only
   redacted evidence.

## Database Scripts

The custom Frappe app owns its schema and workflow. The deployment runs the
schema migration itself; you do not need to run `bench migrate` by hand.

Operational commands (safe to re-run; they are idempotent):

```powershell
# Operational stock and master data (the intended seed).
.\scripts\infra\seed-operational-catalog.ps1

# Re-apply the operational site configuration (warehouse, timezone).
.\scripts\infra\configure-operational-site.ps1

# Re-provision the Company and its defaults.
docker compose --project-name crispy-haven-frappe `
  --project-directory C:\web\crispy-haven-restaurant `
  --env-file .env `
  -f dev-backend/infrastructure/frappe/frappe_docker/compose.yaml `
  -f dev-backend/infrastructure/frappe/frappe_docker/overrides/compose.mariadb.yaml `
  -f dev-backend/infrastructure/frappe/frappe_docker/overrides/compose.redis.yaml `
  -f dev-backend/infrastructure/compose/frappe.override.yaml `
  exec -T backend bench --site site1.local execute crispy_haven.company_setup.provision_crispy_haven_company
```

Test-only helpers such as
`crispy_haven.tests.full_cycle_validation.prepare_full_cycle_fixtures` create
**test fixtures**. They are not part of the deployment path and must never be
run against the operational site. Run them only against a disposable test
site.

Do not paste passwords, API keys, access tokens, or real customer/payment data
into scripts or documentation.

## Deployment Instructions

### Prerequisites

- Git
- Node.js and npm (for the four standalone frontends)
- Docker Desktop/Engine with Docker Compose v2
- PowerShell 5.1 or later

Every command below runs from the **repository root** of the machine it
belongs to. The working directory matters: the Compose files are addressed
relative to the repository root.

Two deployment topologies are documented. Use the one that matches the
laptops you actually have:

| Topology | Laptops | What runs where | Use it when |
|---|---|---|---|
| **[Topology B](#topology-b--three-laptops-stacks-split-across-two-machines)** | 3 | Laptop B runs Frappe, Laptop C runs Crispy Haven Kong + Adapter, Laptop A runs the four apps | **Current December 19 demo topology** |
| **[Topology A](#topology-a--two-laptops-alternate-setup)** | 2 | Laptop B runs both stacks, Laptop A runs the four apps | Alternate two-laptop setup |
| [Single machine](#single-machine-everything-on-one-laptop) | 1 | Everything | Local development |

For the current split Topology B, follow its explicit shared-commit
update gate and deploy Laptop B's Frappe stack before enabling Laptop C's
business APIs. The alternate single-host topologies have their own deployment
sequence below.

---

## Topology A — two laptops (alternate setup)

Laptop **B** hosts both Docker stacks. Laptop **A** is the presentation
machine and hosts only the four standalone apps. The two laptops are joined by
the shared mobile hotspot.

### Step 1 — Laptop B: install and deploy both backend stacks

Run everything on laptop B from the repository root.

**1a. Clone and initialize the submodules.** The Frappe Docker base and the
HRMS app are Git submodules; without them the build cannot run:

```powershell
Set-Location C:\web
git clone <repository-url> crispy-haven-restaurant
Set-Location C:\web\crispy-haven-restaurant

git submodule update --init --recursive
.\scripts\infra\verify-submodules.ps1 -Init
```

Three submodules are required, and `hrms` contains a nested `frappe-ui`
submodule that `--recursive` initialises for you:

| Submodule | Path | Provides |
|---|---|---|
| `frappe_docker` | `dev-backend/infrastructure/frappe/frappe_docker` | The Frappe Docker compose files |
| `hrms` | `dev-backend/infrastructure/erpnext/apps/hrms` | The HRMS app |
| `hrms/frappe-ui` | `dev-backend/infrastructure/erpnext/apps/hrms/frappe-ui` | The HRMS UI, nested inside `hrms` |

`verify-submodules.ps1` compares each submodule's checked-out `HEAD` with the
revision recorded in the repository's index, so an empty, missing or
wrongly-initialized submodule fails loudly instead of silently continuing.

**1b. Create the environment.**

```powershell
.\scripts\infra\new-dev-env.ps1
.\scripts\infra\validate-env.ps1 -Scope All
```

`new-dev-env.ps1` copies `dev-backend/config/.env.example` to the ignored
root `.env` and replaces every `__GENERATE_*__` placeholder with a unique
value from .NET's cryptographic RNG. It **refuses to overwrite an existing
`.env`**.

**1c. Publish Kong so laptop A can reach it.** Edit the root `.env` and set:

```ini
KONG_PROXY_BIND_ADDRESS=0.0.0.0
KONG_ADMIN_BIND_ADDRESS=127.0.0.1
FRAPPE_HTTP_BIND_ADDRESS=127.0.0.1
```

`KONG_PROXY_BIND_ADDRESS=0.0.0.0` publishes the Kong proxy on every network
interface, which is what lets laptop A reach it over the hotspot. The
Kong **admin** API stays on loopback — it must never be exposed to the
network. Leave `FRAPPE_HTTP_BIND_ADDRESS` on loopback unless a browser on
laptop A must open the Frappe desk (for example to create a staff account);
if you do publish it, use the firewall rule in
[Windows Firewall](#windows-firewall-for-the-hotspot).

Optionally tell Kong which browser origins it may accept, so a browser that
talks to Kong directly is not rejected. Add laptop A's four app origins:

```ini
CH_ALLOWED_ORIGINS=http://<laptop-A-IP>:5183,http://<laptop-A-IP>:5184,http://<laptop-A-IP>:5185,http://<laptop-A-IP>:5186
```

**1d. Deploy both stacks.** The single entry point runs every step in the
correct order and stops at the first failure:

```powershell
.\scripts\infra\deploy.ps1
```

It performs, in order:

1. verify the pinned submodules;
2. create the ignored root `.env` if it does not exist, then validate it;
3. build and start the Frappe stack, wait for readiness, provision the
   Company and its defaults, provision the Adapter service identity, migrate,
   and assert the site is wizard-free;
4. seed the operational stock and master data;
5. build and start the Kong + Adapter stack and verify the Adapter can
   authenticate against ERPNext;
6. run the end-to-end verification.

Run it a second time to confirm idempotency:

```powershell
.\scripts\infra\deploy.ps1 -CheckDuplicates
```

The individual stages, if you need to run them separately, are:

| Step | Command | Working directory |
|---|---|---|
| Build, start, provision and verify the Frappe stack | `.\scripts\infra\up-frappe.ps1` | repository root |
| Seed the operational stock and master data | `.\scripts\infra\seed-operational-catalog.ps1` | repository root |
| Build, start and verify Kong + Adapter | `.\scripts\infra\up-application.ps1` | repository root |
| Verify the whole deployment | `.\scripts\infra\verify-deployment.ps1 -CheckDuplicates` | repository root |

`up-frappe.ps1` internally: validates `.env` → verifies the pinned
submodules → ensures the integration network → builds the custom image →
starts the stack → **waits for `site-init` to finish and for `backend` and
`frontend` to become healthy** → verifies the ERPNext setup API contract →
provisions the Company and its defaults → configures the operational
warehouse → provisions the Adapter service identity → runs `bench migrate`
(including the `after_migrate` creation of Sales Order `custom_ch_table_number`)
→ runs `bench --site <site> enable-scheduler` → asserts the scheduler is active
and the site is wizard-free. The scheduler is required for periodic jobs such
as expiring unpaid orders.

**1e. Verify laptop B on its own.**

```powershell
.\scripts\infra\verify-deployment.ps1 -CheckDuplicates
```

**1f. Open the desk on laptop B.** `http://localhost:8081`. The site is fully
provisioned; the setup wizard is **not** shown. Sign in as `Administrator`
with `SITE_ADMIN_PASSWORD` from the root `.env`.

**1g. Create the staff accounts manually** in the Frappe interface — **Users** →
**Add User** → enable the account → add exactly one operational role
(`Cashier` or `Kitchen Staff`) → **Set Password**. See
[the runbook above](#4-creating-staff-accounts-manual-by-design). No
deployment script creates human staff accounts.

### Step 2 — Laptop A: install and run the four standalone apps

Laptop A needs **no Docker and no submodules**. It runs the four Vite
frontends, which talk to Kong over the hotspot.

**2a. Clone the repository.**

```powershell
Set-Location C:\web
git clone <repository-url> crispy-haven-restaurant
Set-Location C:\web\crispy-haven-restaurant
```

The submodules are deliberately **not** initialized here: only the backend
stacks need them, and the apps do not.

**2b. Point the apps at the Kong on laptop B.** Create each app's `.env` and
change `KONG_URL` from `http://localhost:8003` to laptop B's hotspot
address:

```powershell
if (-not (Test-Path apps\kiosk\.env)) { Copy-Item apps\kiosk\.env.example apps\kiosk\.env }
if (-not (Test-Path apps\cashier\.env)) { Copy-Item apps\cashier\.env.example apps\cashier\.env }
if (-not (Test-Path apps\kds\.env)) { Copy-Item apps\kds\.env.example apps\kds\.env }
if (-not (Test-Path apps\status-board\.env)) { Copy-Item apps\status-board\.env.example apps\status-board\.env }
```

In **each** of the four `.env` files:

```ini
KONG_URL=http://<laptop-B-IP>:8003
VITE_API_BASE=/api/v1
```

`KONG_URL` is the target of the Vite development-server proxy, so the browser
only ever talks to the app's own origin. Do **not** point the browser at
Kong or the Adapter directly.

For Cashier, also set the origin the QR code points at. It must be an origin
the **phone** can reach, and it must not be `localhost`:

```ini
VITE_PORT=5184
VITE_CASHIER_PUBLIC_URL=http://<laptop-A-IP>:5184
```

**2c. Install and run the four apps.** Use one PowerShell terminal per app:

```powershell
Set-Location C:\web\crispy-haven-restaurant\apps\kiosk; npm ci; npm run dev
Set-Location C:\web\crispy-haven-restaurant\apps\cashier; npm ci; npm run dev
Set-Location C:\web\crispy-haven-restaurant\apps\kds; npm ci; npm run dev
Set-Location C:\web\crispy-haven-restaurant\apps\status-board; npm ci; npm run dev
```

The apps use fixed ports and fail instead of silently moving to another port.

### Step 3 — Verify the demo across the two laptops

On **laptop A**, confirm Kong is reachable over the hotspot:

```powershell
Invoke-WebRequest -Uri "http://<laptop-B-IP>:8003/health" -UseBasicParsing | Select-Object StatusCode
```

`200` means laptop A can reach Kong. Then open each app on laptop A:

| App | URL on laptop A |
|---|---|
| Kiosk | `http://localhost:5183` |
| Cashier | `http://localhost:5184` |
| KDS | `http://localhost:5185` |
| Status Board | `http://localhost:5186` |

Create an order in the Kiosk, process the payment in the Cashier, complete
the checklist in the KDS, and watch the Status Board. In the browser's
Network panel every request must go to the **app's own origin** and be
proxied to Kong; no browser request goes directly to the Adapter or Frappe.

If Kong returns `403` or the browser reports a CORS error, `CH_ALLOWED_ORIGINS`
on laptop B does not list laptop A's origins. Set it and re-run
`.\scripts\infra\up-application.ps1` on laptop B — the Kong configuration is
re-imported when the origins change.

---

## Topology B — three laptops (stacks split across two machines)

Use this topology when the two Docker stacks are on different machines, for
example when three laptops are available. Laptop **B** runs the Frappe stack,
laptop **C** runs Kong and the Adapter, and laptop **A** runs the four
operational apps plus the restricted loopback-only Admin Console.

For the December 19 demo, follow the gated sequence below: update both
repositories to the same pushed commit first, redeploy and verify Laptop B's
Frappe stack, then redeploy and verify Laptop C's Kong + Adapter stack. Although
the application stack can start in infrastructure-only mode, do not use that
as a reason to skip the shared-commit and deployment gates.

Current private hotspot/LAN addresses (update if DHCP changes): Laptop A
192.168.125.181, Laptop B 192.168.125.47, and Laptop C 192.168.125.248.
A-to-C and C-to-B backend traffic currently uses this private LAN. Cloudflare
Quick Tunnel is the preferred public HTTPS entry for the Cashier QR phone page;
Tailscale Funnel remains an optional alternate. B and C are not currently
verified as members of A's Tailscale tailnet.

### First GitHub update and two-machine redeployment

After the first GitHub push is complete, use the exact same full commit SHA on
both machines. Do not use `deploy.ps1` for this split topology, and do not
redeploy either stack before the repository update is complete.

1. On Laptop B, preserve its local `.env`, ensure the repository working tree
   is clean, then update and verify the exact pushed revision:

   ```powershell
   .\scripts\infra\update-repository.ps1 -Scope Frappe -ExpectedCommit <40-character-commit-sha>
   ```

2. On Laptop C, update its repository to the **same** commit SHA before either
   backend stack is redeployed. Preserve its local `.env`; do not clean,
   reset, stash, or overwrite unrelated files or containers:

   ```powershell
   .\scripts\infra\update-repository.ps1 -Scope Application -ExpectedCommit <same-40-character-commit-sha>
   ```

   If this command fast-forwards the repository but then stops at Application
   environment validation because the service-identity credentials are missing
   or stale, do not deploy. Record the actual HEAD SHA, import the minimal
   handoff in step 5, then rerun the updater to complete validation.

3. Confirm both machines report the exact same commit SHA. Only then redeploy
   Frappe on Laptop B and run its local verification:

   ```powershell
   .\scripts\infra\up-frappe.ps1
   .\scripts\infra\seed-operational-catalog.ps1
   .\scripts\infra\verify-deployment.ps1 -Scope Frappe -CheckDuplicates
   ```

4. Export the three required Adapter identity values from Laptop B into the
   minimal ignored handoff file. Transfer it privately to Laptop C; never send
   it in chat, email, screenshots, or Git:

   ```powershell
   .\scripts\infra\export-erpnext-api-credentials.ps1
   ```

5. On Laptop C, import that handoff file into its existing root `.env`,
   confirm `ERPNEXT_URL` points to Laptop B and `CH_INFRASTRUCTURE_ONLY=false`,
   then run the updater again only if step 2 stopped at environment validation.
   Deploy Kong + Adapter once the shared commit and Application environment
   are both verified. Delete the transfer copy from both machines:

   ```powershell
   .\scripts\infra\import-erpnext-api-credentials.ps1 -FromEnvFile "<path-to-minimal-handoff-file>"
   .\scripts\infra\update-repository.ps1 -Scope Application -ExpectedCommit <same-40-character-commit-sha>
   .\scripts\infra\up-application.ps1
   .\scripts\infra\verify-deployment.ps1 -Scope Application
   ```

Both machines must be on the same pushed commit before either redeployment.
If either updater refuses because the worktree is dirty, stop and preserve or
reconcile local changes; never force, reset, stash, or discard them just to
make the update pass.

### Step 1 — Laptop B: the Frappe stack

**1a. Clone, initialize submodules, create the environment** — the same as
[Topology A step 1a](#step-1--laptop-b-install-and-deploy-both-backend-stacks)
and [1b](#step-1--laptop-b-install-and-deploy-both-backend-stacks).

**1b. Publish the Frappe desk so laptop C can reach it.** In the root `.env`:

```ini
FRAPPE_HTTP_BIND_ADDRESS=0.0.0.0
```

The Frappe frontend serves both the desk and `/api/method/*`, so port `8081`
is the single address Laptop C needs. Create an inbound Windows Firewall rule
for TCP 8081 that allows Laptop C's hotspot/LAN IP `192.168.125.248` only; do not open
the database or Redis ports.

**1c. Deploy the Frappe stack only.** Do not run `deploy.ps1` here — it also
deploys the application stack. Run the Frappe stack on its own:

```powershell
.\scripts\infra\up-frappe.ps1
.\scripts\infra\seed-operational-catalog.ps1
```

`up-frappe.ps1` provisions the Company, the global defaults, the operational
warehouse and the **Adapter service identity**. The service identity is
provisioned from `ERPNEXT_API_KEY` and `ERPNEXT_API_SECRET` in laptop B's
`.env`, so **laptop C must use the same pair** — see
[step 2c](#2c-import-the-minimal-erpnext-credential-handoff-from-laptop-b).

**1d. Verify laptop B on its own.**

```powershell
.\scripts\infra\verify-deployment.ps1 -Scope Frappe -CheckDuplicates
```

### Step 2 — Laptop C: the Kong + Adapter stack

**2a. Clone and create the environment.**

```powershell
Set-Location C:\web
git clone <repository-url> crispy-haven-restaurant
Set-Location C:\web\crispy-haven-restaurant

.\scripts\infra\new-dev-env.ps1
.\scripts\infra\validate-env.ps1 -Scope Application
```

The submodules are not needed on laptop C — only the Frappe stack builds
them. `validate-env.ps1 -Scope Application` checks exactly the variables the
Kong and Adapter stacks need.

Before deployment, set the Kong proxy to listen on the network interface while
keeping the Admin API loopback-only:

```ini
KONG_PROXY_BIND_ADDRESS=0.0.0.0
KONG_ADMIN_BIND_ADDRESS=127.0.0.1
```

Restrict inbound TCP 8003 in Windows Firewall to Laptop A's hotspot/LAN IP
`192.168.125.181`. Do not create an inbound rule for port 8004 or Adapter port 3000.

**2b. Point the Adapter at the Frappe on laptop B.** In laptop C's root
`.env`:

```ini
ERPNEXT_URL=http://192.168.125.47:8081
ERPNEXT_FRONTEND_URL=http://192.168.125.47:8081
APPROVED_IMAGE_PROXY_HOSTNAMES=192.168.125.47
APPROVED_IMAGE_PROXY_PORTS=80,443,8080,8081
```

The Docker service names `frappe-backend` and `frappe-frontend` only resolve
inside the Docker network, and that network is **not** shared between two
different machines. The Adapter must therefore use laptop B's address, and
the same address must be listed in `APPROVED_IMAGE_PROXY_HOSTNAMES` or the
Adapter refuses to start. The port has to be listed in
`APPROVED_IMAGE_PROXY_PORTS` as well: the Frappe frontend publishes on 8081,
and only 80, 443 and 8080 are allowed by default.

**2c. Import the minimal ERPNext credential handoff from Laptop B.** The
Adapter authenticates with the API key and secret provisioned onto the service
identity. On Laptop B, create the transfer file with
`export-erpnext-api-credentials.ps1`; it contains only `ERPNEXT_SITE`,
`ERPNEXT_API_KEY`, and `ERPNEXT_API_SECRET`, not the full `.env`. Transfer it
privately to Laptop C, then run:

```powershell
.\scripts\infra\import-erpnext-api-credentials.ps1 -FromEnvFile "<path-to-minimal-handoff-file>"
```

The importer preserves unrelated Laptop C settings and backs up its previous
`.env`. It never prints the secret values or passes them on a command line.
Delete the transfer copy after verifying the import. Do not transfer the full
Laptop B `.env`.

**2d. Deploy the application stack after Laptop B is verified.** On
Laptop C, confirm `ERPNEXT_URL` uses Laptop B's private hotspot/LAN address
and `CH_INFRASTRUCTURE_ONLY=false`, then deploy once:

```powershell
.\scripts\infra\up-application.ps1
.\scripts\infra\verify-deployment.ps1 -Scope Application
```

The Adapter-to-ERPNext readiness check is mandatory. The deployment fails
rather than being treated as complete if the private route or service identity
is wrong. `up-application.ps1` uses the Application Compose project and
`up -d --build`; it does not run `down`, `down -v`, or volume pruning. Compose
may recreate Application containers, but named database/Redis volumes and the
other laptop's Frappe stack are not removed or touched. Keep Kong proxy port 8003 reachable from Laptop A
on the private hotspot/LAN; Kong Admin 8004 and Adapter 3000 remain private/loopback-only.

### Step 3 — Laptop A: the four standalone apps

For all four apps, set KONG_URL to Laptop C's private hotspot/LAN address. In
Cashier's apps/cashier/.env, also set the public Cloudflare Quick Tunnel URL:

~~~ini
KONG_URL=http://192.168.125.248:8003
VITE_CASHIER_PUBLIC_URL=https://<generated-host>.trycloudflare.com
~~~

The QR URL is the public Cloudflare Quick Tunnel on Laptop A; it serves
Cashier's phone page on port 5184. The phone does not need Tailscale. Do not
expose Kong or the Adapter through the public tunnel. The generated hostname
changes when the tunnel restarts, so set VITE_CASHIER_PUBLIC_URL and rebuild
Cashier before creating QR codes. See [Public demo checkout access](docs/DEMO-PUBLIC-ACCESS.md)
for setup and shutdown steps; Tailscale Funnel is an optional alternate.

### Step 4 — Verify the split deployment

From laptop C, confirm the Frappe desk on laptop B is reachable:

```powershell
Invoke-WebRequest -Uri "http://192.168.125.47:8081/api/method/frappe.ping" -UseBasicParsing |
  Select-Object StatusCode, Content
```

From laptop A, confirm Kong on laptop C is reachable and the public status
route is responding:

```powershell
Invoke-WebRequest -Uri "http://192.168.125.248:8003/health" -UseBasicParsing | Select-Object StatusCode
Invoke-WebRequest -Uri "http://192.168.125.248:8003/api/v1/status" -UseBasicParsing | Select-Object StatusCode, Content
```

The minimum connection gate is:

- Laptop B: `verify-deployment.ps1 -Scope Frappe` passes its local Frappe ping,
  HRMS asset, wizard-free, and service-identity checks.
- Laptop C: `verify-deployment.ps1 -Scope Application` passes Kong health,
  Kong-to-Adapter routing, and the Adapter's authenticated `/ready` call to
  Laptop B's Frappe endpoint. With business APIs enabled, `/ready` is mandatory.
- Laptop A: Kong `/health` and `/api/v1/status` are reachable at Laptop C's
  address; each app's `/api` proxy is then checked from its own browser origin.

Before enabling these ports on the hotspot, add Windows Defender Firewall
inbound rules scoped to the peer machine's current hotspot IPv4 address only:
Laptop B permits TCP 8081 from Laptop C; Laptop C permits TCP 8003 from Laptop A.
Do not expose Kong Admin TCP 8004, the Adapter's internal TCP 3000, or any
Frappe database/Redis ports to the hotspot. Recheck the peer addresses after a
hotspot reconnect. HTTP between the two backend machines is plaintext; use only
a trusted private hotspot/network and do not reuse credentials from an
untrusted network.

Then open the four apps on laptop A and run the Kiosk → Cashier → KDS → Status
Board flow.

---

## Single machine (everything on one laptop)

This is the development topology and the one the automated verification
covers. Use the canonical fresh-clone sequence:

1. **Clone the repository** (this repository, not a fork or a copy):

   ```powershell
   Set-Location C:\web
   git clone <repository-url> crispy-haven-restaurant
   Set-Location C:\web\crispy-haven-restaurant
   ```

2. **Initialize every submodule recursively** and verify them:

   ```powershell
   git submodule update --init --recursive
   .\scripts\infra\verify-submodules.ps1 -Init
   ```

3. **Create the environment** and validate it before any container starts:

   ```powershell
   .\scripts\infra\new-dev-env.ps1
   .\scripts\infra\validate-env.ps1 -Scope All
   ```

4. **Deploy:**

   ```powershell
   .\scripts\infra\deploy.ps1
   ```

5. **Open `http://localhost:8081`.** The site is fully provisioned; the setup
   wizard is **not** shown.

6. **Create the staff accounts manually** — **Users** → **Add User** → enable
   the account → add exactly one operational role (`Cashier` or
   `Kitchen Staff`) → **Set Password**.

7. **Start the four standalone apps** (separate terminals, ports `5183`-`5186`):

   ```powershell
   if (-not (Test-Path apps\kiosk\.env)) { Copy-Item apps\kiosk\.env.example apps\kiosk\.env }
   if (-not (Test-Path apps\cashier\.env)) { Copy-Item apps\cashier\.env.example apps\cashier\.env }
   if (-not (Test-Path apps\kds\.env)) { Copy-Item apps\kds\.env.example apps\kds\.env }
   if (-not (Test-Path apps\status-board\.env)) { Copy-Item apps\status-board\.env.example apps\status-board\.env }
   ```

8. **Run the infrastructure tests** after both stacks are running:

   ```powershell
   .\scripts\infra\test-infrastructure.ps1
   ```

### Windows Firewall for the hotspot

Windows Defender Firewall blocks inbound connections by default. When another
laptop must reach a published port, allow it once, as an administrator:

```powershell
New-NetFirewallRule -DisplayName "Crispy Haven demo ports" -Direction Inbound `
  -Protocol TCP -LocalPort 8003,8081 -Action Allow -Profile Private
```

Only open the ports that a remote machine genuinely needs. The Kong **admin**
API (`8004`) must never be opened.

---

### Recovery and rerun behaviour

- **The deployment is idempotent.** Running `deploy.ps1` again re-uses the
  existing Company, price lists, warehouses, service identity and catalog
  records and creates no duplicates. `verify-deployment.ps1 -CheckDuplicates`
  asserts that state.
- **A failed stage stops the sequence.** A failed readiness check, migration,
  seed or Adapter authentication test prevents the next stage from running.
  Fix the reported problem and re-run `deploy.ps1`; it resumes at the failed
  stage.
- **A partial Company is never accepted.** The provisioning function runs the
  ERPNext setup stages individually, verifies the resulting records after each
  stage, and rolls back to the stage savepoint on failure — reporting which
  stage failed. Re-running the deployment resumes from a safe state.
- **To restart the stacks without deleting data**, use
  `.\scripts\infra\down-frappe.ps1` and `.\scripts\infra\down-application.ps1`.
  These run `docker compose down` **without** `-v`, so the database volumes
  and all data are preserved.
- **To roll back to a backup**, restore the site database from
  `recovery-backups/` as described in
  `dev-backend/infrastructure/erpnext/docs/README.md`, then re-run
  `deploy.ps1` to re-apply the configuration.

### Common failure symptoms and their actual fixes

| Symptom | Cause | Fix |
|---|---|---|
| `A fresh clone must not proceed with missing source dependencies.` | A submodule is empty, missing or at the wrong revision | `git submodule update --init --recursive`, then re-run `.\scripts\infra\verify-submodules.ps1 -Init` |
| `The .env file is not usable` naming a variable | The variable is missing, still a `__GENERATE_*__` placeholder, or too short | Delete the root `.env` and re-run `.\scripts\infra\new-dev-env.ps1`, or edit the named variable in `.env` directly |
| `The site-init container failed with exit code N` | The site could not be created, or an app failed to install | Read `docker compose ... logs site-init` output printed by the script; the failing `bench` command is named in the log |
| `The site is not wizard-free.` | The Company, a global default, or the service identity is missing | Re-run `.\scripts\infra\up-frappe.ps1`; it re-runs the provisioning stages |
| `Required company Crispy Haven - CH does not exist.` | `configure_operational_site` ran before the Company was provisioned | Run `.\scripts\infra\up-frappe.ps1`, which provisions the Company first |
| `Customer Walk-in Kiosk Customer is not configured.` | The ERPNext site was provisioned without the Kiosk's required walk-in Customer | Run `.\scripts\infra\up-frappe.ps1` to provision and verify the customer |
| `The Adapter could not authenticate against ERPNext` | The service identity is missing, or the `.env` credentials do not match the site | Re-run `.\scripts\infra\up-frappe.ps1` to re-provision the identity from `.env`, then `.\scripts\infra\up-application.ps1` |
| `The Adapter could not resolve frappe-backend` (host-run Node) | A Docker-only service hostname was used from Windows | Set `ERPNEXT_URL=http://localhost:8081` in the host-run Adapter's environment — do not rename the Docker service |
| `ECONNREFUSED` on port 8081 | The Frappe frontend is not published or not healthy | Re-run `.\scripts\infra\up-frappe.ps1` and wait for the readiness stage |
| Credentials were exposed in a log or a screenshot | A secret was printed | Run `.\scripts\infra\rotate-erpnext-api-credentials.ps1` to generate a new pair and re-provision it |
| `DEFERRED: the Adapter could not reach ERPNext at …` | The Frappe stack is not running yet, or it runs on another machine | **Not an error** while `CH_INFRASTRUCTURE_ONLY=true` — the stack is healthy and `/health` works. Deploy the Frappe stack, or set `CH_INFRASTRUCTURE_ONLY=false` once ERPNext is reachable |
| `GET /api/v1/status` returns **503** with "Business workflows are disabled" | `CH_INFRASTRUCTURE_ONLY=true` — business APIs are switched off on purpose | Expected in infrastructure-only mode; `verify-deployment.ps1` asserts this 503 instead of failing. Set `CH_INFRASTRUCTURE_ONLY=false` to enable the business APIs |
| A browser call to Kong is rejected with a CORS error | The calling app's origin is not in Kong's allow-list | Add the app's origin to `CH_ALLOWED_ORIGINS` in `.env` **on the machine running Kong**, then re-run `.\scripts\infra\import-kong-config.ps1` |
| `getaddrinfo ENOTFOUND frappe-backend` from the other laptop | Docker service names only resolve inside one machine's Docker network | On the Kong/Adapter machine set `ERPNEXT_URL=http://<frappe-machine>:8081` and `ERPNEXT_FRONTEND_URL=http://<frappe-machine>:8081` (the Frappe frontend proxies the API), and add that host to `APPROVED_IMAGE_PROXY_HOSTNAMES` |
| `Invalid ERPNEXT_FRONTEND_URL: http://<frappe-machine>:8081` — the Adapter container restarts in a loop | The image-proxy allowlist only permits ports 80, 443 and 8080, but the Frappe frontend publishes on 8081 | Add `APPROVED_IMAGE_PROXY_PORTS=80,443,8080,8081` to the Kong/Adapter machine's `.env` and re-run `.\scripts\infra\up-application.ps1` |
| The Adapter reaches ERPNext but is rejected with **401** | The two machines hold different `ERPNEXT_API_KEY` / `ERPNEXT_API_SECRET` pairs, because each `.env` is generated randomly | On the Adapter machine run `.\scripts\infra\import-erpnext-api-credentials.ps1 -SourceEnvPath <frappe-machine>\.env` to copy the Frappe machine's pair |
| The other laptop cannot reach the Frappe desk or the Kong proxy | The published ports still bind to loopback (`127.0.0.1`) | Set `FRAPPE_HTTP_BIND_ADDRESS=0.0.0.0` (and `KONG_PROXY_BIND_ADDRESS=0.0.0.0` where applicable) in `.env` on the serving machine, then allow the port through Windows Firewall |
| `The site-init container (crispy-haven-frappe-site-init-1) did not finish within the timeout` | The one-shot site creation exceeded the timeout, or the container never started | The script prints the `site-init` log before failing; check it for the failing `bench` command, then re-run `.\scripts\infra\up-frappe.ps1` |

### Credentials

- The root `.env` holds every shared secret for both stacks. It is ignored by
  Git and must never be committed.
- `ERPNEXT_API_KEY` and `ERPNEXT_API_SECRET` are the Adapter's server-to-server
  ERPNext credentials. They are read from the **container environment**, never
  from a command line, and are never printed by any script.
- To rotate them after accidental exposure:

  ```powershell
  .\scripts\infra\rotate-erpnext-api-credentials.ps1
  ```

Do not copy `.env`, credentials, generated volumes, or database data from the
original machine.

### Public QR payment demo via Cloudflare Quick Tunnel

Topology B uses a Cloudflare Quick Tunnel as the default temporary public HTTPS
entry for the Cashier-hosted QR phone page. Remote phones and tablets can open
the generated URL from different networks without joining Tailscale. Only the
Cashier preview on Laptop A is tunneled; Kong, Kong Admin, Adapter, Frappe,
MariaDB and Redis remain private. Private A↔C and C↔B backend traffic continues
over the hotspot/LAN; B and C are not currently verified as members of A's
Tailscale tailnet.

Cloudflare Quick Tunnel URLs are random and change when the tunnel restarts.
Set VITE_CASHIER_PUBLIC_URL to the exact URL printed by cloudflared before
building Cashier; this value is embedded at build time. The URL is temporary,
and anyone who has it can reach the public Cashier page. Keep the public tunnel
restricted to the Cashier preview and do not include internal/admin services.

Tailscale Funnel on Laptop A remains an optional alternate public entry. It
uses HTTPS port 10000 so the existing private Tailscale Serve routes on ports
443 and 8443 remain untouched. Customer phones do not need Tailscale for either
public URL. Both tunnel setup, QR URL build-time requirements, verification
and shutdown instructions are in
[Public demo checkout access](docs/DEMO-PUBLIC-ACCESS.md).
## Proof of Deployment on a Separate Machine

The separate-machine proof remains pending. Existing deployment captures are stored in `docs/screenshot-evidence/`; they are not a substitute for new presentation-machine proof. Update or add evidence only after the applicable deployment is separately authorized.

**Deployment screenshot evidence folder:** `docs/screenshot-evidence/`

Separate-machine deployment proof remains pending until the required hostname/IP, timestamp, service state, URL/API response, and redacted logs are captured on the presentation setup.

Each new proof capture must show the component's install and deployment,
including hostname/IP, timestamp, service status, URL/API response, and
redacted logs.

## List of Members and Responsibilities

| Member | Responsibility |
|---|---|
| Jay Mark Cama | Lead tester; Kong + Adapter |
| Aaron Aldrick Balansag | ERPNext custom app |
| Ana Christshabelle Soriano | Cashier POS |
| Kaizen Macaraeg | Kiosk |
| Grecko Casilang | KDS |
| Christian Dwayne Caubat | Status Board |

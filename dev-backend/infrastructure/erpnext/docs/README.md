# Crispy Haven ERPNext Component

The ERPNext component runs the pinned Frappe/ERPNext/HRMS stack in Docker and
installs the `crispy_haven` Frappe app on it. ERPNext remains authoritative for
Sales Orders, stock reservation, stock issue, Payment Entries, Sales Invoices,
and accounting.

This is the **dockerized Frappe/ERPNext + custom `crispy_haven` app**
deployment. It is separate from the dockerized Kong + Adapter deployment
(`dev-backend/infrastructure/kong`): both read the same root `.env`, but they
run as independent Compose projects and can be installed, started, stopped, and
removed independently.

| | |
|---|---|
| Compose project | `crispy-haven-frappe` |
| Compose files | `dev-backend/infrastructure/frappe/frappe_docker/compose.yaml`, `dev-backend/infrastructure/frappe/frappe_docker/overrides/compose.mariadb.yaml`, `dev-backend/infrastructure/frappe/frappe_docker/overrides/compose.redis.yaml`, `dev-backend/infrastructure/compose/frappe.override.yaml` |
| Desk URL | `http://127.0.0.1:8081` |
| Health probe | `http://127.0.0.1:8081/api/method/frappe.ping` |
| Internal backend | `http://frappe-backend:8000` (Docker-internal only) |
| Integration network | `crispy-haven-dev-integration` (external, shared with the Kong + Adapter stack) |

## Prerequisites

- Git, Docker Desktop/Engine, Docker Compose v2, PowerShell.
- The repository submodules. Two of them are required for this component:

  | Submodule | Path | Provides |
  |---|---|---|
  | `frappe_docker` | `dev-backend/infrastructure/frappe/frappe_docker` | The Frappe Docker compose files |
  | `hrms` | `dev-backend/infrastructure/erpnext/apps/hrms` | The HRMS app |

  `hrms` contains a nested `frappe-ui` submodule that `--recursive`
  initialises. `scripts/infra/verify-submodules.ps1` asserts that all three
  are initialized **and** at the revision recorded in the repository's index.

## Install and deploy (integrated dev environment)

All commands run from the **repository root**
(`C:\web\crispy-haven-restaurant`). The working directory matters: the
Compose files are addressed relative to the repository root.

**This stack installs and deploys on its own.** It does not need the Kong +
Adapter stack to be present, and it may be deployed before or after it. The
deployment script is `up-frappe.ps1`; `deploy.ps1` runs it as the first step
of a same-machine deployment.

### The canonical sequence

```powershell
Set-Location C:\web\crispy-haven-restaurant

# 1. Verify the pinned submodules (initialises them on a fresh clone).
.\scripts\infra\verify-submodules.ps1 -Init

# 2. Create the ignored root .env with generated secrets.
.\scripts\infra\new-dev-env.ps1

# 3. Validate .env before any container starts.
.\scripts\infra\validate-env.ps1 -Scope All

# 4. Build, start, provision and verify the Frappe stack.
.\scripts\infra\up-frappe.ps1

# 5. Seed the operational stock and master data.
.\scripts\infra\seed-operational-catalog.ps1

# 6. Verify the whole deployment end to end.
.\scripts\infra\verify-deployment.ps1 -CheckDuplicates
```

Step 4 is the whole Frappe deployment in one command. It runs, in order:

| Order | Action | Detail |
|---|---|---|
| 1 | Validate `.env` | Every required variable present, no unresolved `__GENERATE_*__` placeholder, secrets long enough. Reports names and lengths only — never values. |
| 2 | Verify the pinned submodules | `git submodule update --init --recursive`, then assert each submodule's `HEAD` matches its recorded revision. |
| 3 | Ensure the integration network | Creates `crispy-haven-dev-integration` if it does not exist. |
| 4 | Build the custom image | `docker compose build backend`. |
| 5 | Start the stack | `docker compose up -d`. |
| 6 | **Wait for readiness** | `site-init` must exit `0`; `backend` and `frontend` must report healthy. A successful image build or container start is *not* proof that onboarding is complete. |
| 7 | Verify the ERPNext setup API contract | `crispy_haven.company_setup.verify_setup_contract` — asserts the pinned ERPNext exposes the expected setup helper and argument contract. |
| 8 | Provision the Company and its defaults | `crispy_haven.company_setup.provision_crispy_haven_company` (see below). |
| 9 | Configure the operational site | `crispy_haven.site_setup.configure_operational_site` — creates `Main-Kitchen CH` and the `Walk-in Kiosk Customer`, then sets the site timezone. |
| 10 | Provision the Adapter service identity | `crispy_haven.service_identity.provision_service_identity`. |
| 11 | Migrate | `bench migrate`. |
| 12 | **Assert the site is wizard-free** | `crispy_haven.company_setup.assert_site_is_wizard_free`. |
| 13 | Assert the service identity | `crispy_haven.service_identity.assert_service_identity`. |

Every stage aborts the sequence on failure. A failed readiness check,
migration, seed or authentication test prevents the next stage from running.

### This stack on the demo laptops

The Frappe stack is one of the two Docker stacks. Where it runs depends on
how many laptops the demo uses.

#### Topology A — two laptops (the December 19 default)

Laptop **B** hosts both Docker stacks. Laptop **A** runs the four standalone
apps and reaches this stack only through Kong, so the Frappe desk does not
have to be published on the network.

Run steps 1 to 6 above on laptop B, then:

```powershell
.\scripts\infra\verify-deployment.ps1 -Scope Frappe -CheckDuplicates
```

`-Scope Frappe` verifies only what this stack owns: the desk, the
wizard-free assertion, the operational records, the service identity and the
absence of duplicates. It does not require the Kong + Adapter stack.

To open the Frappe desk from **laptop A** — for example to create a staff
account from the presentation machine — publish the desk and open the port:

```ini
# In the root .env on laptop B
FRAPPE_HTTP_BIND_ADDRESS=0.0.0.0
```

```powershell
# As administrator, on laptop B
New-NetFirewallRule -DisplayName "Crispy Haven demo ports" -Direction Inbound `
  -Protocol TCP -LocalPort 8003,8081 -Action Allow -Profile Private
```

Then open `http://<laptop-B-IP>:8081` from laptop A.

#### Topology B — three laptops (this stack on its own machine)

Laptop **B** runs only this stack; laptop **C** runs Kong and the Adapter.

Run steps 1 to 5 above on laptop B, with one change to the root `.env`:

```ini
FRAPPE_HTTP_BIND_ADDRESS=0.0.0.0
```

The Frappe frontend serves both the desk and `/api/method/*`, so port `8081`
is the single address laptop C needs in order to reach ERPNext. Publish only
that port — never the Kong admin API.

Verify this stack on its own:

```powershell
.\scripts\infra\verify-deployment.ps1 -Scope Frappe -CheckDuplicates
```

**The ERPNext API credentials are provisioned here, from this machine's
`.env`.** Step 10 of `up-frappe.ps1` writes `ERPNEXT_API_KEY` and
`ERPNEXT_API_SECRET` onto the service identity user. When the Adapter runs on
another machine, that machine's `.env` must carry the same pair — copy them
with `scripts/infra/import-erpnext-api-credentials.ps1`, which reads them
from a file and never from a command line.

### Stop and remove this stack only

```powershell
.\scripts\infra\down-frappe.ps1
```

`down-frappe.ps1` runs `docker compose down` **without** `-v`, so the database
volumes and all data are preserved. It does not touch the Kong + Adapter
stack.

## Automatic Company and default setup (no setup wizard)

ERPNext's `after_install` creates **no** Company. On a fresh site there are
zero Company records, which is why the ERPNext setup wizard normally appears
and why `configure_operational_site` used to fail with
`Required company Crispy Haven - CH does not exist.`

The deployment now provisions the Company itself, using ERPNext's **supported
programmatic** helper
(`erpnext.setup.setup_wizard.setup_wizard`). This is the ERPNext-side
"programmatical use" helper — *not* the whitelisted HTTP endpoint
`frappe.desk.page.setup_wizard.setup_wizard.setup_complete`, which runs the
full interactive stage list.

`crispy_haven.company_setup.provision_crispy_haven_company` invokes the three
upstream stages **individually** so that a failure identifies the stage:

1. `stage_fixtures(args)` — the master data the seed needs (Item Groups,
   `Material Receipt` Stock Entry Type, Territories, Customer/Supplier Groups,
   UOMs, …).
2. `setup_company(args)` — the Fiscal Year and the Company with its chart of
   accounts.
3. `setup_defaults(args)` — `Standard Buying` / `Standard Selling` Price Lists,
   the `PHP` Currency, `Global Defaults`, and Stock Settings.

Each stage runs inside a `frappe.db.savepoint(...)`. After each stage the
function **independently verifies** that the expected records exist. This
verification is mandatory rather than optional, because upstream's
`make_records` swallows insert errors: it rolls back to a savepoint and logs
`Exception during Setup` **without re-raising**, so a `setup_complete()` call
can silently half-succeed. On a verification mismatch the stage is rolled back
and the error names the failed stage.

`setup_company` is the only non-idempotent stage, so it is guarded: if the
Company already exists, its `abbr`, `default_currency` and `country` are
validated, and a **conflict throws** rather than silently overwriting. On a
rerun the Company is reused and only the idempotent fixtures and defaults
stages run.

### The Company identity

Provisioning uses the project's existing source of truth, not new values:

| Field | Value |
|---|---|
| `company_name` (and therefore the Company `name`) | `Crispy Haven - CH` |
| `abbr` | `CH` |
| `country` | `Philippines` |
| `default_currency` | `PHP` |
| `chart_of_accounts` | `Philippines` |
| `domain` | `Restaurant` |
| Fiscal year | the current calendar year |

`abbr = CH` matters: ERPNext's `Warehouse.autoname` appends `" - " + abbr`,
so the default warehouses are created as exactly the names
`site_setup.py` expects — `All Warehouses - CH`, `Stores - CH`,
`Work In Progress - CH`, `Finished Goods - CH`, `Goods In Transit - CH`.

### Why the wizard is not shown

Frappe forces the setup wizard while `frappe.is_setup_complete()` is false.
That value is true only when **both** the `frappe` and the `erpnext` rows of
the `Installed Application` record have `is_setup_complete = 1`, and those rows
are recomputed on every `bench migrate`:

- the `frappe` row is complete when a **System User** exists other than
  `Administrator`/`Guest`;
- the `erpnext` row is complete when **any Company** exists.

The deployment therefore creates the Company, creates the Adapter service
System User (which satisfies the first condition), and then runs `bench
migrate` so the rows are recomputed naturally. **No flag is written directly** —
the underlying records genuinely exist, so this is not a faked wizard
completion.
The custom `Crispy Haven Adapter Service` role must have Frappe
`desk_access=1` so Frappe derives `user_type=System User`. Its document
permissions remain the explicit, restricted set in `service_identity.py`; no
operational manager role is granted.

`crispy_haven.company_setup.assert_site_is_wizard_free` asserts the real
preconditions: one Company named `Crispy Haven - CH` with the expected
`abbr`/`default_currency`/`country`; correct `Global Defaults`
(`default_company`, `default_currency`, `country`); both `Installed
Application` rows complete; a non-Administrator System User present; and
`frappe.is_setup_complete()` true.

The provisioning path also performs a routing correction after `bench migrate`.
Frappe v16 may leave `desktop:home_page=setup-wizard` in `DefaultValue` even
after the Company and user conditions make the site globally setup-complete.
In that case `crispy_haven.company_setup.configure_completed_desk_home_page`
changes only the stale `setup-wizard` value to Frappe's normal `workspace`
home page. An administrator's different, explicit valid Desk home-page choice
is preserved. `assert_site_is_wizard_free` rejects a persisted setup-wizard
home page and an effective cached wizard route; provisioning explicitly
invalidates Frappe's defaults cache. `verify-deployment.ps1` also checks an
authenticated `/desk` response instead of relying only on the boot JSON.

**Consequence for the first browser visit:** open `http://127.0.0.1:8081` and
the desk opens. You are **not** asked to create an Administrator account, to
choose a company, or to repeat any ERPNext onboarding step.

## HRMS asset publication

The custom image is a two-stage build. The `hrms-build` stage copies Node/Yarn
from the Node 22 stage, installs the pinned HRMS source, runs
`bench setup requirements --node hrms`, and runs `bench build --app hrms`.
The Dockerfile verifies that hashed bundle files exist under
`/home/frappe/frappe-bench/sites/assets/hrms/dist/js` and
`/home/frappe/frappe-bench/sites/assets/hrms/dist/css` during the build, then
copies the publication to `/home/frappe/frappe-bench/assets/hrms` in the final
runtime image and verifies `assets/hrms/js/setup_wizard.js` there.

The final runtime stage copies the complete asset directory and repeats the
same checks. It does not install Node or Yarn. Node.js remains a build-only
dependency. `verify-deployment.ps1` finds the hashed HRMS JS and CSS bundle
filenames in the backend image, then GETs those exact URLs and
`assets/hrms/js/setup_wizard.js` through the published frontend port. It fails
if any asset is missing or is not HTTP 200.

## Seed the shared live catalog (items, prices, images, stock)

The operational seed runs **after** the Company, the defaults, the warehouse
and the service identity exist, and **before** the Adapter is used for
business APIs. It is a separate, ordered step:

```powershell
Set-Location C:\web\crispy-haven-restaurant
.\scripts\infra\seed-operational-catalog.ps1
```

The script copies `scripts/shared-live-seed.py`, `docs/product-catalog.csv`
and `docs/item-images/` into the backend container, runs
`bench --site <FRAPPE_SITE_NAME> execute crispy_haven.shared_live_catalog.seed_shared_live_catalog`,
prints the JSON report, and removes the temporary module from the container
again.

`scripts/shared-live-seed.py` is the **operational** seed. It is not a test
fixture, and no test-only record is written to the operational site.

The seed is idempotent (safe to re-run) and prints a JSON report. It
creates/updates:

- One Item Group per catalog category (the first image of each category also
  becomes the Item Group image) and the 47 stock/sales Items (`stock_uom=Nos`,
  PHP `standard_rate`, description, and `image` attached from
  `docs/item-images/<category>/<file>` and set on the Item record)
- One `Item Price` per item in the `Standard Selling` price list (PHP, selling,
  `valid_from` today)
- The `Material Receipt` Stock Entry Type and the current calendar Fiscal Year
  if missing
- One submitted `Material Receipt` Stock Entry into `Main-Kitchen CH`:
  25 units per item by default, 3 for `2pc-crispy-chicken-rice` (low-stock
  demo item), and 0 for `choco-float` (out-of-stock demo item)

The fiscal year is **derived from the current date** rather than hardcoded, so
the stock receipt keeps working from 1 January of the following year.

Verify in the desk at `http://127.0.0.1:8081`: the Item list shows image
thumbnails, each Item has exactly one `Standard Selling` price, and
Stock Ledger / Bin shows the seeded quantities for `Main-Kitchen CH`. Rows
ER-13/ER-14 and the `er-seed.png` screenshot in [TESTING.md](TESTING.md) define
the verification evidence.

## Create staff accounts (manual, in the Frappe frontend)

Staff accounts are created manually in the desk UI. **No script creates
them.** The Adapter service identity
(`shared-live-adapter@example.test`, role `Crispy Haven Adapter Service`) is an
infrastructure account provisioned automatically by `up-frappe.ps1`; it is not
a staff account and must never be handed to a human.

1. Sign in to `http://127.0.0.1:8081` as `Administrator` (use
   `SITE_ADMIN_PASSWORD` from the root `.env`).
2. Open **Users** and choose **Add User** (or **New User**).
3. For each staff member fill in **Email**, **First Name**, **Last Name**, set
   **Enabled**, and add the matching entry in **Roles**:
   - Cashier POS user → role `Cashier`
   - Kitchen display user → role `Kitchen Staff`

   Add **exactly one** operational role. The Adapter maps a Frappe user to an
   application role only when the user holds no role outside
   `{Cashier, Kitchen Staff}` (plus the implicit `All`/`Guest` roles), so a
   staff user that also holds a privileged role is rejected by the Adapter.

   Do not assign the Cashier or Kitchen Staff roles to the `Administrator`
   account; it is only for site configuration and password recovery.
4. Set the initial password with **Set Password** on the user record (or send a
   welcome email and let the user set it). Use test passwords only in the dev
   environment, and never put a real password in source, logs, or screenshots.
5. Verify the account end to end: sign out, then sign in to the Cashier app at
   `http://localhost:5184` with the Cashier account, and to KDS at
   `http://localhost:5185` with the Kitchen Staff account. Both apps
   authenticate through Kong at `http://localhost:8003`.
6. Password recovery later: as `Administrator`, open **Users**, select the
   staff user, and choose **Set Password**.

The staff accounts may display as `Website User`; this is expected because
their custom roles do not grant ERPNext Desk access. They sign in to the
Cashier/KDS apps, not the ERPNext Desk. The Adapter service identity is the
separate `System User`.

**Privileged roles must never be assigned to ordinary staff.** `Administrator`,
`System Manager`, `Accounts Manager` and `Stock Manager` are for the
administrator only.

## Verify

```powershell
.\scripts\infra\verify-deployment.ps1 -CheckDuplicates
```

This checks the Frappe frontend, the server-side wizard-free assertion, the
browser-equivalent desk check (the `/app` boot payload must contain
`"setup_complete": true` and must **not** contain `setup_wizard_url`), the
operational records, the service identity, the Adapter's authenticated call
into ERPNext, and Kong health and routing.

Use the isolated full-cycle runner and the component's Frappe test suite for
the test-only scenarios. Run those only on a fresh disposable site. Use
[TESTING.md](TESTING.md) for the matrix and screenshot checklist.

### Recovering from a partial deployment failure

The deployment steps are idempotent. If `deploy.ps1` stops after the Company
was created but before the wizard-free assertion, correct the reported cause
and rerun `.\scripts\infra\deploy.ps1`; do not delete the database or volumes.
In particular, if the Adapter identity is reported as a Website User, the
next provisioning run upgrades its narrowly scoped service role to Desk access,
promotes the identity to System User, then migrates and rechecks setup state.

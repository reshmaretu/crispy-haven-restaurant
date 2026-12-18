# Crispy Haven — System Architecture

**Canonical topology:** Laptop A hosts the four operational frontends and a loopback-only Admin Console, Laptop C hosts only Crispy Haven's shared Kong + Adapter stack, and Laptop B hosts Frappe/ERPNext/HRMS and the custom app. Laptop C is borrowed/shared hardware; this project's scope excludes every other user's containers, files, workspaces and services there.

## Deployment topology

| Machine | Crispy Haven services | Network role |
|---|---|---|
| Laptop A — frontend host | Kiosk, Cashier, KDS, Status Board (Vite ports 5183–5186); restricted Admin Console (`127.0.0.1:5187`) | Browser entry point; Admin Console is loopback-only; Vite proxies same-origin `/api` requests to Laptop C |
| Laptop C — shared gateway host | **Crispy Haven's** Kong CE 3.6 + Node/Express Adapter; PostgreSQL 15 for Kong; Redis 7 for operational locks | Kong proxy TCP 8003; Adapter internal TCP 3000 |
| Laptop B — backend host | Frappe, ERPNext, HRMS, `crispy_haven`; MariaDB 11.8; Redis cache/queue; scheduler, workers and WebSocket | Authoritative business system; Frappe frontend host TCP 8081 |

Laptop C is shared/borrowed hardware. Only the Crispy Haven Kong + Adapter deployment is in this project's scope. Do not inspect, stop, reconfigure, or use another owner's containers or workspaces. This topology describes where the gateway belongs; it does not assert that Laptop C or its services are currently online. When that host or stack is offline, browser API requests routed through Kong cannot reach the Adapter or ERPNext.

## Canonical diagram

![Crispy Haven three-machine system architecture](architecture-diagram.png)

Editable Mermaid source: [architecture-diagram.mmd](architecture-diagram.mmd). Rendered vector: [architecture-diagram.svg](architecture-diagram.svg). Raster export: [architecture-diagram.png](architecture-diagram.png).

## Logical architecture

```mermaid
flowchart LR
  subgraph A["Laptop A — Browser applications"]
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
  subgraph G["Crispy Haven gateway — crispy-haven-application"]
    KG["Kong CE 3.6 — proxy :8003"]
    AD["Node / Express Adapter — internal :3000"]
    PG[("PostgreSQL — Kong routes and plugins")]
    RL[("Redis — Adapter operational locks")]
    KG --> AD
    KG --- PG
    AD --- RL
  end
  subgraph B["Crispy Haven business backend — crispy-haven-frappe"]
    FE["Frappe web / API"]
    APP["Crispy Haven custom app"]
    ERP["ERPNext business documents"]
    MDB[("MariaDB — authoritative business data")]
    RC[("Redis — Frappe cache")]
    RQ[("Redis — background job queue")]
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
    JWT["Staff JWT — browser to Kong"]
    SESS["Frappe staff session — cashier / kitchen actions"]
    SVC["Adapter service API credential — server only"]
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

## Request and data flow

1. A browser loads one of the four operational Vite applications or the loopback-only Admin Console on Laptop A.
2. The browser calls same-origin `/api/v1` paths. It never calls the Adapter or ERPNext directly.
3. Vite forwards those requests server-side to the configured `KONG_URL` (the Crispy Haven Kong proxy on Laptop C in the current three-laptop topology).
4. Kong applies route and gateway policies, then forwards approved traffic to the Adapter's internal port 3000.
5. The Adapter authenticates staff against Frappe, applies application-role and business/lifecycle rules, and uses server-only ERPNext service credentials.
6. Frappe/ERPNext on Laptop B is authoritative for Users, Items, stock, Sales Orders, payment/accounting records and custom Crispy Haven fields.

The browser Network panel shows the request to its Vite origin (for example, `http://localhost:5183/api/v1/menu`). The Vite-to-Kong hop is server-side, not a second browser request. Correlate the request with gateway/Adapter logs when available.

## Vite gateway configuration — fail fast

The four operational Vite configs require the non-public `KONG_URL` setting. The Admin Console has its own Vite config, binds to `127.0.0.1:5187`, and defaults to `http://127.0.0.1:8000`; set `KONG_URL` to the approved Kong proxy on split-machine deployments. The proxy target is **not** a `VITE_*` browser variable.

- `KONG_URL` is mandatory. Vite now throws a clear startup error if it is absent.
- The value must be a valid `http://` or `https://` origin.
- `.env.example` intentionally leaves `KONG_URL` blank and documents the single-machine and split-machine forms. Copy it to the ignored app-local `.env`, then set the reachable Kong origin.
- Single-machine development example: `KONG_URL=http://127.0.0.1:8003`.
- Current split-machine deployment: set `KONG_URL` to the reachable Laptop C Kong address or a stable private-network address. Do not commit a LAN IP, Tailscale IP, tunnel URL, or credentials.
- Restart the affected Vite process after changing `KONG_URL`. Both dev and preview proxies use the same target.

This prevents a missing setting from silently falling back to `localhost:8003` on Laptop A and sending requests to the wrong machine.

## Infrastructure and persistence

| Service | Host | Purpose / data |
|---|---|---|
| Kong CE 3.6 | Laptop C | API gateway, route matching, JWT verification on protected routes, CORS and rate limiting |
| PostgreSQL 15 (`kong-database`) | Laptop C | Kong database-backed configuration/state; separate from ERPNext MariaDB |
| Node.js / Express Adapter | Laptop C | Authentication/JWT, role enforcement, order/payment/fulfillment rules, ERPNext integration |
| Redis 7 (`operational-redis`) | Laptop C | Shared expiring operational locks; not ERPNext cache/queue |
| Frappe / ERPNext / HRMS / `crispy_haven` | Laptop B | Business application and authoritative records |
| MariaDB 11.8 (`db`) | Laptop B | ERPNext site database |
| Redis 7 (`redis-cache`) | Laptop B | Frappe/ERPNext cache |
| Redis 7 (`redis-queue`) | Laptop B | Background job queue |
| Scheduler / workers / WebSocket | Laptop B | Scheduled jobs, queued work and realtime Frappe communication |

Frappe backend, database and Redis services are internal to their Docker networks. Kong's Admin API is management-only and must not be exposed as a public frontend API; on the audited Laptop C deployment it is loopback-bound on host port 8004.

## Frontend responsibilities

| Application | Port | Implemented responsibility |
|---|---:|---|
| Kiosk | 5183 | Public menu and stock display; server-priced order creation; browser-local offline outbox and idempotent replay |
| Cashier | 5184 | Staff order queue; eligible unpaid-order edits; Cash and simulated Card/E-Wallet payment; receipt, eligible void, full refund and handover |
| KDS | 5185 | Kitchen queue; per-item checklist; approved fulfillment transitions; reasoned rejection of eligible Received orders |
| Status Board | 5186 | Public read-only status projection using `GET /status` polling; current UI does not consume SSE |
| Admin Console | 5187 | Local-only, read-only operational overview; requires the dedicated `Crispy Haven Application Admin` role and uses `GET /admin/overview` |

## Remote access without a paid domain

No paid custom domain is required for the December 19 demo. Topology B separates private backend connectivity from the public customer checkout page.

- **Private backend network:** Laptop A reaches Laptop C Kong, and Laptop C Adapter reaches Laptop B Frappe, over the current private hotspot/LAN addresses. B and C are not verified as members of A's Tailscale tailnet; do not use assumed Tailscale IPs for backend hops.
- **Cloudflare Quick Tunnel:** the preferred temporary public QR entry on Laptop A. It forwards only to the Cashier preview on loopback port 5184. Remote phones and tablets can open the generated URL from different networks without joining Tailscale. The hostname is random; update VITE_CASHIER_PUBLIC_URL and rebuild Cashier whenever it changes.
- **Tailscale Funnel:** an optional alternate public QR entry on Laptop A using HTTPS port 10000. It also forwards only to the Cashier preview; customer phones do not need Tailscale to use the public Funnel URL.
- **A named Cloudflare Tunnel with a stable custom hostname:** requires a domain managed through Cloudflare DNS. Because a paid domain is out of scope, this is not selected.
- Any tunnel only forwards to a running origin. It does not keep a powered-off laptop, stopped Cashier preview, stopped Kong/Adapter, or stopped ERPNext stack available.
- Neither public tunnel exposes Kong, Kong Admin, Adapter, Frappe, MariaDB, or Redis. Do not expose Vite development servers or the Kong Admin API as production services. A production deployment should serve built frontend assets behind a controlled web server/reverse proxy and protect staff routes with authentication/access policy.
- Laptop C is shared/borrowed hardware. Only positively identified Crispy Haven resources may be inspected or operated with the Crispy Haven owner's authorization; every other user's containers, workspaces, files and services remain out of scope. Tunnel setup remains on Laptop A only.

See [Public demo checkout access](DEMO-PUBLIC-ACCESS.md) for the LAN routing, optional Tailscale path, start/stop commands, and demo limitations.


## Payment reconciliation and demo-only behavior

- The E-Wallet phone page is a simulated demonstration. It does not contact Maya, GCash, QRPH, a bank, or a card provider and does not represent real settlement.
- Adapter menu prices now prefer the configured Standard Selling Item Price over Item.standard_rate, matching the price-list basis used by ERPNext Sales Orders; standard_rate is only a fallback when no price-list row exists.
- Offline Kiosk orders display an estimated total until the gateway accepts the replay. The adapter returns the ERPNext-authoritative total and currency; the Kiosk persists that result, replaces the estimate after sync, and surfaces permanent 4xx rejections instead of continuing to claim the order was saved successfully.
- Dine-in Kiosk orders can carry an optional table label in T07 format. The Adapter validates it, ERPNext persists it in custom_ch_table_number, and client-reference replay treats a changed table label as a different request. Take-out orders cannot carry a table label.
- The backend selects the simulated outcome; the phone page only polls the backend. Simulated attempts and demo Payment Entries cannot be reconciled as real Cash advances.
- Payment reconciliation now verifies Cash method/account parity, non-demo Payment Entry identity, exact received and allocated amounts, and eligible order/attempt states. Confirmed payment replay cannot reopen a rejected, voided, or expired order.
- Kitchen-acceptance reconciliation is limited to submitted orders still Awaiting Kitchen with an Outcome Unknown acceptance. It cannot move rejected or terminal orders back to Preparing.
- Reconciliation routes remain disabled for all users because the approved least-privilege role set is intentionally empty. No role was created or enabled. See [Reconciliation safety boundary](RECONCILIATION-SAFETY.md).

## Security and trust boundaries

- Browser clients never receive ERPNext API credentials.
- Browser clients call only their own Vite origin's `/api/v1` paths.
- Kong is the API gateway; the Adapter is an internal upstream.
- Only the Adapter holds the ERPNext service credential pair.
- Kong PostgreSQL, Adapter operational Redis, ERPNext MariaDB, and Frappe Redis cache/queue are distinct services.
- Staff JWTs are verified at Kong and application role/lifecycle rules are also enforced by the Adapter.
- The Admin Console binds to loopback only; Kong verifies its JWT, the Adapter revalidates the Frappe session and exact application role, and the Frappe method independently rejects disabled users, platform Administrator identities, and users with additional application roles.
- The `Crispy Haven Application Admin` role has no Desk access or DocType permissions; the initial dashboard is read-only and exposes only aggregate counts and a limited public-reference projection.
- Card and E-Wallet flows are simulations; they do not represent real acquirer authorization or settlement.
- The Frappe demonstration site `site1.local` is explicitly configured with `crispy_haven_demo_mode=true`, `crispy_haven_demo_environment=isolated`, `crispy_haven_demo_payment_scenario=success`, and the verified Adapter service identity. Its 64-byte capability secret is stored only in the site configuration and is never returned to a browser or written to documentation/logs. No payment was initiated during this remediation.
- The Adapter API key was verified against the API key stored on `shared-live-adapter@example.test` without displaying the credential; a read-only Item resource request succeeded.

Detailed current deployment, test, and operational handoff: [OPERATIONS-REMEDIATION.md](OPERATIONS-REMEDIATION.md).

## Stock Reservation Entry authorization boundary

- Cashier and Kitchen Staff do not receive direct Stock Reservation Entry write, create, submit, cancel or delete permissions. No role permissions were expanded during remediation.
- The custom app's internal `_cancel_active_order_stock_reservations()` helper selects only active Stock Reservation Entries for the target Sales Order and delegates to `_cancel_order_stock_reservations()`.
- The permission bypass is set only on each reservation document while its internal `cancel()` runs, then restored. The Sales Order's public API authorization and existing actor/session checks remain in force.
- Expiry, cashier void, kitchen rejection without an advance, and order modification now use this internal boundary before the generic Sales Order cancellation or item replacement path. Kitchen rejection with an advance retains its existing reservation reconciliation path.
- Scheduled expiry now creates a per-order database savepoint and rolls back that candidate before logging/re-raising an exception, preventing a caught reservation failure from leaving partial reservation/status writes.
- The existing Adapter Service role's broad Stock Reservation Entry permissions were not changed; they remain a separate least-privilege review item.

## Isolated payment demonstration configuration

The only configured demonstration site is `site1.local` in the positively identified `crispy-haven-frappe` development Compose project. The Card/E-Wallet demo flags and scenario are site-scoped; the Adapter identity is `shared-live-adapter@example.test`. The capability secret is stored in the Frappe site configuration, not in frontend build variables. The QR flow exposes only a per-attempt capability, never the server secret. Non-isolated environments must continue to reject simulated payment operations. No live Card or E-Wallet attempt has been performed or verified.

## Kong E-Wallet status route

The live Kong database now contains the additive `demo-payment-status` GET/OPTIONS route for `~/api/v1/demo/payment-attempts/[^/]+/status$`, with `strip_path=false`, upstream service `crispy-haven-api` at Adapter port 3000, and a route-scoped local rate limit of 60 requests/minute. The route is also present in `dev-backend/infrastructure/kong/kong.local.yml`. Live reconciliation must remain additive: inspect the exact route first, create only if absent, attach the route-scoped plugin, then verify the route and unrelated payment routes. Do not rerun the full Kong import script against a partial live database.

## Expiry scheduler status — 2026-12-18

The expiry method imports and its one-minute Scheduled Job Type is registered and not stopped. The scheduler process is running and reports active; however, the observed job has no recorded last execution, the inspected queues and failed-job registries were empty, and no matching expiry Error Log was found. Three overdue orders were selected by the same UTC timestamp filter. Scheduler dispatch/worker execution remains unverified. Do not manually run the expiry method or trigger catch-up against the live site.

## Verification status (2026-12-17)

- Four app test suites: Kiosk 59/59, Cashier 35/35, KDS 10/10, Status Board **3/3** passed after the Status Board fail-state regression fix (107 tests total).
- Four production builds: passed; Status Board was rebuilt after its UI fix.
- Read-only `GET /api/v1/menu` through each Vite proxy (ports 5183–5186) and direct to the known Kong endpoint returned HTTP 200. The Kiosk menu UI rendered. Cashier and KDS loaded their staff sign-in pages, but no credentials were entered and no authenticated requests were made.
- Status Board live `GET /api/v1/status` is unstable and returned HTTP 503 `DEPENDENCY_UNAVAILABLE` (stale public status source) during the latest captured browser run. Its UI now shows the connection warning without also claiming there are no active orders.
- New app-only UI screenshots and request/response JSON traces are stored under each app's `docs/screenshot-evidence/` directory. They are not DevTools screenshots.
- Native DevTools Network-panel screenshots with the matching requests selected remain pending. Full authenticated workflows (Kiosk order create/offline replay; Cashier login/payment/refund; KDS checklist/lifecycle; Status Board cross-app order propagation) were not executed.

## Laptop A source verification (2026-12-18)

- All five frontend apps (Kiosk, Cashier, KDS, Status Board, Admin Console) resolved Vite 6.4.6. npm audit reported zero vulnerabilities for each app, and all five production builds passed. Cashier emitted a non-blocking large-chunk warning.
- Kiosk automated suite passed 62/62 after the offline replay reconciliation fix; the Kiosk production build passed.
- Adapter Node test suite passed 169/169, including price-list precedence and Dine-in table-number replay.
- Disposable ERPNext tests passed: order validation 28/28, Decision 94 reconciliation 38/38, payment-attempt API 28/28, payment-operation helpers 7/7 (101 total). Python AST parsing passed; `bench migrate` completed in the isolated audit site with the new Sales Order table-number field included in the `after_migrate` custom-field setup. The optional Frappe Flow hook logged a missing `ps` executable warning but did not fail migration or tests.
- Tailscale Funnel on Laptop A port 10000 and Cloudflare Quick Tunnel both passed an external HTTPS round-trip to a temporary loopback test responder. The responder was stopped immediately after the check.
- The Cashier build embeds the Tailscale Funnel URL. The Cashier preview server is not running, so the public tunnel URLs do not currently serve the app. Start preview only after Laptop B/C redeployment and private API routing are verified.
- On 2026-12-18, Laptop B and Laptop C were accessed only for positively identified Crispy Haven resources. The missing Kong status route was added and the isolated Frappe demo configuration was updated. Application source changes have not been deployed; no live application image was rebuilt and no application container was restarted. Laptop A's remaining browser acceptance and separate-machine proof remain pending.

## Related documentation

- Root runbook: [README.md](../README.md)
- Public demo access: [DEMO-PUBLIC-ACCESS.md](DEMO-PUBLIC-ACCESS.md)
- Reconciliation safety: [RECONCILIATION-SAFETY.md](RECONCILIATION-SAFETY.md)
- Frontend matrices: `apps/<app>/docs/TESTING.md`
- Backend matrices: `dev-backend/infrastructure/<component>/docs/TESTING.md`
- Raster architecture figure: [architecture-diagram.png](architecture-diagram.png)
- Editable vector figure: [architecture-diagram.svg](architecture-diagram.svg)

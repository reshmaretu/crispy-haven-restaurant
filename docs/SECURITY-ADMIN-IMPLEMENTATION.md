# Admin Console and Security Remediation

**Status:** Implemented and verified in an isolated Laptop A environment. Production deployment and authorized-user acceptance remain pending.

## Admin Console boundary

- The Admin Console is a separate frontend at `apps/admin-console`.
- Vite dev and preview bind to `127.0.0.1` only on port `5187`; the UI is not exposed to the LAN by default.
- The UI has no public registration and uses the existing Adapter login/session flow.
- JWTs remain in browser memory only; the console does not persist them in `localStorage` or `sessionStorage`.
- Kong applies JWT verification and a route-specific rate limit to `GET /api/v1/admin/overview`.
- The Adapter requires the `administrator` application role for every `/api/v1/admin/*` request and revalidates the Frappe session/current role.
- ERPNext independently checks that the authenticated Frappe user is enabled and has exactly the `Crispy Haven Application Admin` role. It rejects Guest, the built-in `Administrator` identity, disabled users, and users with any additional application role.
- The new Frappe role has `desk_access=0` and no Custom DocPerm records. The role setup hook does not silently re-enable an existing role that an administrator has disabled.
- Cashier and Kitchen role mappings are unchanged.
- The dashboard is read-only. It exposes aggregate order/payment-attempt counts and up to eight recent orders with public reference, status, date, total, and currency. The query excludes orders without a public reference. It does not expose ERPNext document names, customer details, or mutation controls.

## Provisioning and access

1. Install or migrate the `crispy_haven` app. Its normal role setup hook creates the dedicated role.
2. An authorized ERPNext administrator must explicitly assign `Crispy Haven Application Admin` to a designated human account. Do not assign it to the Adapter service identity, cashier, or kitchen users.
3. The designated account must have exactly that one application role (apart from Frappe's implicit `All`/`Guest` roles). Do not add `Cashier`, `Kitchen Staff`, `System Manager`, or other application capabilities.
4. Use a unique strong password and MFA if supported by the site identity policy. The built-in Frappe `Administrator` account is deliberately rejected by the Admin Console API.
5. Start the console locally from `apps/admin-console` with `npm ci` then `npm run dev`. Default URL: `http://127.0.0.1:5187`.
6. Set `KONG_URL` to the approved Kong proxy if it is not `http://127.0.0.1:8000`. In the split-machine topology, point it at the private Laptop C Kong address.
7. Do not change Vite's bind host to `0.0.0.0`, publish port 5187 to the LAN, or expose the Vite dev server through a public tunnel. Remote administration requires a separately managed private network and HTTPS reverse proxy with access controls.

## Additional security notes

- The UI's local-only bind is defense in depth, not a substitute for server-side authorization.
- The Frappe method repeats the role check, so bypassing Kong/Adapter does not bypass application-role authorization.
- Kong's local rate-limit policy is instance-local; multi-instance deployments need shared Redis-backed rate limiting and a review of trusted proxy configuration.
- Staff HTTP traffic on an untrusted LAN is not acceptable for production. Use HTTPS end-to-end (or a trusted private tunnel) before real staff credentials are used outside an isolated demo network.
- The dashboard is intentionally read-only. Staff management, menu edits, payment reconciliation, accounting actions, and order mutations require separate least-privilege contracts and audit coverage.

## Verification evidence (2026-12-18)

- Adapter test suite: **169/169 passed** (rerun on 2026-12-18).
- Admin Console production build: passed; full `npm audit` reported **0 vulnerabilities**.
- Frappe test runner on a fresh disposable site: **6/6 passed**. Coverage includes non-admin denial, mixed-role denial, Guest/built-in Administrator denial, disabled-user denial, no Desk/DocType permissions on the dedicated role, and the minimal public projection.
- Disposable Frappe site: `admin-disposable.local`, project `ch-admin-disposable`, using Laptop A's local `crispy-haven-erpnext:v16.63.0` image. It had its own database/site volumes and isolated Docker networks; Frappe frontend was loopback-bound on port 18081.
- Kong declarative config parsing: local and test configs parsed successfully after the documented template substitutions. The test Kong runtime used a DB-less disposable configuration on loopback port 18002 with the custom error-envelope plugin loaded.
- Runtime checks through disposable Kong: `GET /health` returned HTTP 200; `GET /api/v1/admin/overview` without a JWT and with an invalid JWT both returned HTTP 401; a non-existent-account login returned HTTP 401; an OPTIONS preflight returned HTTP 200.
- Admin Console Vite runtime: `GET /` returned HTTP 200; the proxied admin overview returned HTTP 401 without authentication; the listening socket was verified as `127.0.0.1:5187`.
- `git diff --check` and the Admin Console production build passed.

## Remaining acceptance gates

- A successful sign-in and authorized `GET /api/v1/admin/overview` response using a designated disposable human account were not exercised. The Frappe tests cover the authorization and projection logic, while the live Kong checks cover unauthenticated rejection.
- Production TLS/reverse-proxy behavior, remote access, and multi-instance rate limiting remain untested.
- No staff account was granted the new role. Existing Cashier/Kitchen accounts and passwords were not used.
- No live operational ERPNext site, Laptop B, or Laptop C was modified. No GitHub commit/push or remote deployment was performed.
- The disposable stack is test-only and must be removed after the verification run; it is not a deployment target.

# Crispy Haven Admin Console

Restricted, read-only application overview for a designated Application Admin.

## Local setup

```powershell
Copy-Item .env.example .env
npm ci
npm run dev
```

Open http://127.0.0.1:5187. Set KONG_URL in .env to Laptop C's reachable private Kong proxy URL, normally http://<Laptop-C-private-LAN-IP>:8003. The gateway must be explicitly configured; the app does not silently fall back to a localhost Kong instance.

## Access controls

- Vite dev and preview bind to `127.0.0.1` only; keep the host unchanged.
- Kong verifies the staff JWT and applies the Admin API rate limit.
- The Adapter requires the `administrator` application role and revalidates the Frappe session/current roles.
- Frappe independently requires an enabled user with exactly the `Crispy Haven Application Admin` role (excluding implicit `All`/`Guest` roles).
- The built-in Frappe `Administrator` identity and accounts with additional application roles are rejected.
- JWTs stay in memory only. The UI has no registration, no persistent token storage, and no write controls.

The dedicated role is provisioned by the `crispy_haven` install/migrate hook. Assign it manually to a separate designated account; do not reuse Cashier or Kitchen accounts.

Do not bind this Vite server to `0.0.0.0`, publish port 5187 to the LAN, or expose it through a public tunnel. Vite is for local development only. A production remote-access deployment requires an HTTPS reverse proxy, private-network controls, and a separate security review.

## Verification

```powershell
npm run build
```

The timed browser regressions use the repository's existing Cashier Playwright dependency (no extra Admin Console dependency is installed). From this directory, after `npm ci` has been run in `apps/cashier`:

```powershell
..\cashier\node_modules\.bin\playwright.cmd test --config playwright.config.js
```

The suite verifies the 13-minute JWT refresh boundary and fail-closed return to the sign-in gate when refresh is unavailable. The console consumes only `GET /api/v1/admin/overview` after the standard Adapter login flow. The overview is read-only.

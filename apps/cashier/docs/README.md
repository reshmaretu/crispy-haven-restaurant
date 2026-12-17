# Crispy Haven Cashier

The Cashier is a standalone Vite + React POS application for authenticated
Cashier workflows: order queue and menu; create orders and save eligible unpaid
item edits; Cash or simulated Card/E-Wallet payment; committed receipt and
reprint; eligible unpaid-order void; full refund of completed paid orders; and
handover completion.

## Install and run (integrated dev environment)

Prerequisites: Node.js/npm, the dockerized Kong + Adapter stack running
(`scripts/infra/up-application.ps1`, proxy at `http://127.0.0.1:8003`), and a
Cashier staff account created in the Frappe frontend — see
`dev-backend/infrastructure/erpnext/docs/README.md`.

```powershell
cd apps/cashier
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm ci
npm run dev
```

- URL: `http://localhost:5184` (fixed port)
- The checked-in `.env.example` targets the integrated development Kong at
  `http://localhost:8003`. Do not commit `.env` or secrets.
- The Vite dev server proxies `/api/v1` from the Cashier origin to Kong; no
  browser request goes directly to the Adapter or Frappe.
- In DevTools Network, the browser request will still appear as
  `http://localhost:5184/api/v1/...`; the Vite-to-Kong hop is server-side.
  Verify that second hop in the Kong/Adapter logs while refreshing the app.

## Verify

```powershell
npm run build
npx playwright test --workers=1
```

Use [TESTING.md](TESTING.md) for the verification matrix, evidence names,
and required screenshots. Store screenshots in

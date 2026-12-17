# Crispy Haven Kiosk

The Kiosk is a standalone Vite + React customer ordering application. It
uses Kong `/api/v1` routes, supports offline queue/replay, and renders
server-authoritative menu and order results.

The offline outbox is held in browser storage and replays order creation via
`POST /orders` with the original client reference. The optional
`POST /offline/operations` endpoint is not used by the Kiosk.

## Install and run (integrated dev environment)

Prerequisites: Node.js/npm, and the dockerized Kong + Adapter stack running
(`scripts/infra/up-application.ps1`, proxy at `http://127.0.0.1:8003`). Live
menu data additionally requires the Frappe/ERPNext stack
(`scripts/infra/up-frappe.ps1`) with the seeded catalog — see
`dev-backend/infrastructure/erpnext/docs/README.md`.

```powershell
cd apps/kiosk
Copy-Item .env.example .env
npm ci
npm run dev
```

- URL: `http://localhost:5183` (fixed port; the app fails instead of silently
  moving to another port)
- The checked-in `.env.example` targets the integrated development Kong at
  `http://localhost:8003`. Do not commit `.env` or secrets.
- The Vite dev server proxies `/api/v1` from the Kiosk origin to Kong; no
  browser request goes directly to the Adapter or Frappe.

## Verify

```powershell
npm test
npm run build
```

Use [TESTING.md](TESTING.md) for the matrix and screenshot checklist.

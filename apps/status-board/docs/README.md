# Crispy Haven Status Board

The Status Board is a standalone Vite + React public order-status display.
It consumes the approved public status projection through Kong.
It polls `GET /status`; the registered `GET /status/events` SSE endpoint is
not currently used by this frontend.

## Install and run (integrated dev environment)

Prerequisites: Node.js/npm and the dockerized Kong + Adapter stack running
(`scripts/infra/up-application.ps1`, proxy at `http://127.0.0.1:8003`).

```powershell
cd apps/status-board
Copy-Item .env.example .env
npm ci
npm run dev
```

- URL: `http://localhost:5186` (fixed port)
- The checked-in `.env.example` targets the integrated development Kong at
  `http://localhost:8003`. Do not commit `.env` or secrets.
- The Vite dev server proxies `/api/v1` from the Status Board origin to Kong;
  no browser request goes directly to the Adapter or Frappe.

## Verify

```powershell
npm test
npm run build
```

Use [TESTING.md](TESTING.md) for the matrix and screenshot checklist.

# Crispy Haven KDS

The KDS is a standalone Vite + React kitchen display for authenticated
Kitchen Staff queue, checklist, acceptance, rejection, and READY workflows.
It reads checklist data in the kitchen-queue response, sends checklist changes
through the checklist endpoint, and rejects only Received orders through
`POST /orders/:id/reject` with a required reason and idempotency key.

## Install and run (integrated dev environment)

Prerequisites: Node.js/npm, the dockerized Kong + Adapter stack running
(`scripts/infra/up-application.ps1`, proxy at `http://127.0.0.1:8003`), and a
Kitchen Staff account created in the Frappe frontend — see
`dev-backend/infrastructure/erpnext/docs/README.md`.

```powershell
cd apps/kds
Copy-Item .env.example .env
npm ci
npm run dev
```

- URL: `http://localhost:5185` (fixed port)
- The checked-in `.env.example` targets the integrated development Kong at
  `http://localhost:8003`. Do not commit `.env` or secrets.
- The Vite dev server proxies `/api/v1` from the KDS origin to Kong; no
  browser request goes directly to the Adapter or Frappe.

## Verify

```powershell
npm run build
npx playwright test --workers=1
```

Use [TESTING.md](TESTING.md) for the matrix and screenshot checklist.

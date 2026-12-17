# Crispy Haven Kiosk

Customer-facing self-service ordering kiosk for **Crispy Haven Restaurant**. Built as a standalone Vite + React application (`@crispy-haven/kiosk`, port `5183`) that lives in `apps/kiosk/` and can be installed, run, built, and tested independently of the rest of the restaurant system.

## 1. Overview

The kiosk is the guest-facing touch interface used to browse the menu, build an order, and submit it to the kitchen. Intended users are restaurant customers placing orders at a counter or self-service kiosk screen; staff are **not** users of this app (there are no staff or JWT routes).

### Relationship to the Crispy Haven system

Crispy Haven is a restaurant ordering and point-of-sale system split into several independently deployable apps. The kiosk owns only the public customer flow:

- `GET /api/v1/menu` — menu categories and products (with stock)
- `POST /api/v1/orders` — order creation

Both routes are **public (no JWT)** and are reached through **Kong CE** (`http://localhost:8003` in the integrated development stack), never directly to the Node adapter (`:3000`) or to ERPNext. The kiosk never collects payment: orders are marked payable at the cashier counter.

## 2. Features

Only behavior present in the source is listed. Features that are simulated, partial, or absent are marked explicitly.

### Verified features

- **Menu browsing** — categories and products fetched from `GET /api/v1/menu` and polled every 8 seconds (`src/lib/config.js`, `src/hooks/useMenu.js` via TanStack Query). Each product card shows name, price (₱ formatting), description, and either the product image or a category icon placeholder when `item.image` is empty (`CategoryIcon`, `PlaceholderIcon`).
- **Stock awareness** — out-of-stock items cannot be added; low stock (≤ 5) is badged; items that sell out while in the cart are auto-removed with a toast warning.
- **Item selection & quantity** — "Add to Order" with animated "Added!" state, a persistent cart dock (tray) showing item count and total, quantity stepper with increment/decrement (disabled at stock limits), and item removal via a confirmation dialog.
- **Order type & table** — Dine-In / Take-out selection; table number input (max 4 chars) for dine-in.
- **Pricing** — ticket summary with subtotal, "12% VAT Included", and total due. Menu prices are VAT-inclusive, so payable = subtotal. No discount or tax calculation happens in the kiosk (discounts such as the Senior Citizen / PWD 20% note shown on the confirmation screen are applied at the cashier, not here).
- **Order submission** — every attempt generates a unique `clientRef` (`kiosk-<uuid>`). The submission state machine is `idle → submitting → confirmed | rejected | unknown`:
  - `400/409/422` = definite rejection (order was not accepted).
  - `5xx` / timeout / network failure = "unknown" — the order *may* exist, so retrying reuses the same `clientRef` and items. Sequential retry behavior was verified against the test backend; concurrent duplicates and multiple adapter instances have not been verified.
  - Attempts are persisted to `sessionStorage` so a reload mid-submission is not forgotten.
- **Order confirmation** — order number, type/table, time, item count, total due, "Pay at Cashier" (Cash / Card / E-Wallet), confetti when motion is on, and an auto-reset countdown ("Start New Order").
- **Offline resilience** (mechanics verified in `src/lib/api.js`):
  - If Kong is unreachable, `GET /api/v1/menu` falls back to a static local menu of **47 items** instead of a blank screen. The fallback catalog is assembled in `src/lib/api.js` (`FALLBACK_MENU`) from the kiosk worktree's reconciliation evidence (`docs/erpnext/item-code-reconciliation-v2.md`), which reports all 47 item codes, names, categories, and prices verified against the production menu API (`GET http://127.0.0.1:8000/api/v1/menu`) and confirms each image filename matches its item code exactly under `public/item-images/`. **This session did not independently query production**; the catalog rests on that documented evidence. Item ids, names, categories, prices, and image filenames are treated as evidence-backed; descriptions and stock (`qtyAvailable: 99`, `inStock: true`) are local approximations and are **not** production-verified.
  - The fallback preserves the original five items (`beef-burger`, `chicken-rice`, `chicken-1pc`, `chicken-burger`, `iced-tea`) and uses approved ERPNext item codes as ids throughout.
  - Orders placed while offline (or that fail) are saved to `localStorage` with a local `local-<uuid>` reference and a "queued" status.
  - When the browser regains connectivity (`online` event), queued orders are replayed to Kong automatically (`flushPending`).
- **Loading / empty / error states** — menu loading state from TanStack Query, empty-cart state, toasts (`sonner`) for messages/errors, error panel on the review screen, rejected/unknown order states with a "Check order" action.
- **Accessibility & input** — product cards are keyboard operable (`role="button"`, `tabIndex`, Enter/Space), order type uses `role="radiogroup"`, quantity stepper has `aria-live` polite output, `aria-label`s throughout, and a motion toggle that honors `prefers-reduced-motion` (persisted to `localStorage`).
- **Touch/kiosk deployment** — Vite dev server binds to all interfaces (`host: true`) so the kiosk is reachable from other devices on the LAN.

### Not implemented / explicitly excluded

| Item | Status |
|------|--------|
| Payment processing | **Not implemented.** The codebase notes `BUG-002: no payment step. The order is already PENDING; payment happens at the cashier.` Screen text says "Pay at Cashier". |
| Discounts / tax calculation in the kiosk | **Not calculated here.** VAT is shown as informational ("12% VAT Included"); menu prices are VAT-inclusive and the server prices the order. |
| Staff screens / JWT / authenticated routes | **Not present.** The kiosk uses only public routes. |
| Visible offline banner with pending count | **Not rendered.** `.offline-banner` styles exist in `src/kiosk.css` and `getPendingCount()` is exported from `src/lib/api.js`, but no screen imports or renders them. The offline queue mechanics work; the on-screen banner does not. |
| Explicit mobile/tablet/desktop breakpoints | **Not verified.** Layout targets touch/kiosk use; responsive breakpoints were not confirmed in the CSS. |

## 3. Technology stack

All entries are taken from `apps/kiosk/package.json` and the source imports — nothing is included just because the larger restaurant system uses it.

| Category | Technology | Version |
|----------|------------|---------|
| Framework | React | ^18.3.1 |
| DOM | React DOM | ^18.3.1 |
| Build tool / dev server | Vite | ^6.0.0 |
| React plugin | @vitejs/plugin-react | ^4.3.4 |
| CSS framework | Tailwind CSS | ^4.3.3 |
| Tailwind Vite plugin | @tailwindcss/vite | ^4.3.3 |
| Tailwind animations | tw-animate-css | ^1.4.0 |
| Server state | @tanstack/react-query | ^5.104.5 |
| Animations | motion | ^13.5.1 |
| Animated numbers | @number-flow/react | ^0.6.2 |
| Toasts | sonner | ^2.0.8 |
| Icons | lucide-react | ^0.453.0 |
| Confetti | canvas-confetti | ^1.9.4 |
| UI primitives | shadcn | ^4.22.1 |
| Fonts | @fontsource/inter, @fontsource/fraunces | ^5.3.0 |

Module type: `ES modules` (`"type": "module"`). Language: JavaScript (no TypeScript config in `apps/kiosk`).

## 4. Project structure

```
apps/kiosk/
├── index.html            # Entry HTML. Mounts #root and loads /src/main.jsx
├── favicon.svg
├── package.json          # name: @crispy-haven/kiosk. Scripts: dev, build, preview
├── package-lock.json     # Committed lockfile — use `npm ci` for reproducible installs
├── vite.config.js        # Vite config: React + Tailwind v4, server on :5183 (host: true),
│                         #   proxy /api -> Kong (http://localhost:8003)
├── README.md             # This file
├── public/
│   └── brand/
│       ├── logo.png      # Brand mark shown on the attract/confirm screens
│       └── logo.svg
├── src/
│   ├── main.jsx          # React root: QueryClientProvider + App
│   ├── App.jsx           # App shell: screens, cart state, order submission, idle timeout
│   ├── index.css         # Tailwind imports + design tokens
│   ├── kiosk.css         # Kiosk component styles (imported by App.jsx); includes .offline-banner styles
│   ├── kiosk-extra.css   # Additional stylesheet
│   ├── config.js         # Older duplicate (API_BASE, VAT_RATE) — not imported by the running app
│   ├── api.js            # Older duplicate Kong client — not imported by the running app
│   ├── format.js         # peso() formatting — used by CartScreen/OrderConfirmScreen
│   ├── hooks/
│   │   ├── useMenu.js          # Polls GET /menu (TanStack Query, 8s interval)
│   │   ├── useSubmitOrder.js   # Submission state machine + sessionStorage mirroring
│   │   ├── useToast.js         # sonner wrapper (info/success/danger)
│   │   └── useReducedMotion.js # prefers-reduced-motion + persisted toggle
│   ├── lib/              # Active modules imported by the running app
│   │   ├── api.js        # Kong client: Menu.list, Orders.create, offline queue, flushPending, FALLBACK_MENU
│   │   ├── config.js     # VITE_API_BASE, VITE_USE_MOCK, VITE_SHOW_DEV_NAV, timeouts
│   │   ├── format.js     # peso() + clockTime()
│   │   └── orderAttempt.js # Pure status machine (idle/submitting/confirmed/rejected/unknown); unit-testable
│   ├── screens/
│   │   ├── MenuScreen.jsx         # Category nav, product cards, cart dock
│   │   ├── CartScreen.jsx         # Cart review, qty stepper, remove, order type, table, submit/check
│   │   ├── ReviewConfirmScreen.jsx # Review + bill (net of VAT / VAT / total), place or check order
│   │   ├── OrderConfirmScreen.jsx # Queue-aware confirmation ("submitted" vs "saved offline")
│   │   └── FlowScreens.jsx        # AttractScreen (idle start) + ConfirmScreen (confetti, countdown)
│   └── components/
│       ├── AppHeader.jsx          # Header + step rail + motion toggle
│       ├── CartDock.jsx           # Persistent cart tray (count, total, Review Order)
│       ├── CategoryIcon.jsx       # Lucide icon per category id (image fallback)
│       ├── CenteredConfirmDialog.jsx # Strictly centered modal overlay used by all modals
│       ├── Clock.jsx              # Live clock (en-PH time)
│       ├── ConfirmDialog.jsx      # Native <dialog> confirmation
│       ├── MotionNumberFlow.jsx   # Animated number, static when motion off
│       ├── PlaceholderIcon.jsx    # Icon placeholder when item.image is missing
│       ├── ProductCard.jsx        # Product card: image/name/desc/price/add button
│       ├── ProductImage.jsx       # Product image with fallback behavior
│       ├── QuantityStepper.jsx    # +/- quantity control
│       ├── RemovalConfirmDialog.jsx # Item removal confirmation
│       ├── Skeleton.jsx           # Loading skeleton primitives
│       └── StepRail.jsx           # Select → Review → Confirm progress rail
├── dist/                 # Production build output (generated — do not commit)
└── node_modules/         # Installed dependencies (generated — do not commit)
```

## 5. Prerequisites

- **Node.js** and **npm** — required to install dependencies and run Vite. `package.json` does not pin an `engines` Node version, so no specific version is required by the project; Vite 6 is used.
- **Backend / API** — Kong CE must be running on port `8003` (`dev-backend/infrastructure/compose/application.yaml`) exposing the public routes `GET /api/v1/menu` and `POST /api/v1/orders` for live menu data and order submission. Kong is **not** required to start the dev server: without Kong the kiosk shows the static fallback menu and accepts queue-only (offline) orders.
- No other Crispy Haven services (adapter, ERPNext, frontend monolith) are needed.

## 6. Installation

Run these commands **from the kiosk directory only** — do not install the entire monolithic frontend.

```powershell
# from the repo root
cd apps/kiosk

# Clean, reproducible install (recommended — package-lock.json is committed)
npm ci

# Alternative first-time install
# npm install
```

Use `npm ci` for the committed, reproducible install; use `npm install` only if you need to modify the dependency tree. Neither command touches `frontend/` or any other app.

## 7. Environment configuration

### Where variables go

Create **`apps/kiosk/.env`** (not committed; no `.env` or `.env.example` exists in this folder yet). Vite only exposes variables prefixed with `VITE_` to browser code via `import.meta.env`.

### Variables

| Variable | Required? | Where used | Default | Meaning |
|----------|-----------|------------|---------|---------|
| `KONG_URL` | No | `vite.config.js` (Node side) | `http://localhost:8003` | Target of the `/api` proxy in dev/preview. Loaded from the app `.env` or process environment. |
| `VITE_API_BASE` | No | `src/lib/config.js`, `src/config.js` | `/api/v1` | Client API base path. Must keep the `VITE_` prefix to reach browser code. Relative values resolve against the current origin. |
| `VITE_USE_MOCK` | No | `src/lib/config.js` | `false` | Read as `USE_MOCK = (value === "true")`. No visible behavior driven by this flag was observed in the current build. |
| `VITE_SHOW_DEV_NAV` | No | `src/lib/config.js` | `false` | Read as `SHOW_DEV_NAV = (value === "true")`. No visible behavior driven by this flag was observed in the current build. |

### How the kiosk connects to the API

**Development:** the browser requests `/api/v1/menu` and `/api/v1/orders` relative to the dev server origin (`http://localhost:5183/api/v1/...`). `vite.config.js` proxies `/api` → `KONG_URL` (`http://localhost:8003` by default), so the browser never calls the adapter (`:3000`) or ERPNext directly and never sees ERPNext credentials.

**Production:** with `VITE_API_BASE` unset, the built app calls `/api/v1` on its own origin. Deploy the kiosk behind the same host/path that exposes Kong's public routes, or set `VITE_API_BASE` to the Kong base URL at build time.

### .env.example snippet

```ini
# apps/kiosk/.env.example  (copy to apps/kiosk/.env and adjust as needed)
# Never commit .env or include real credentials here.

# Proxy target for the Vite dev server (read in vite.config.js; NOT VITE_-prefixed)
KONG_URL=http://localhost:8003

# Client API base path (exposed to browser code; keep the VITE_ prefix)
VITE_API_BASE=/api/v1

# Optional flags — read by src/lib/config.js; no visible effect in the current build
VITE_USE_MOCK=false
VITE_SHOW_DEV_NAV=false
```

## 8. Running the kiosk

### Development server

```powershell
cd apps/kiosk
npm install          # first time only (or npm ci)
npm run dev
```

- Vite starts on **`http://localhost:5183/`** (configured port; if occupied, Vite picks the next free port — check the terminal output).
- `host: true` means the server is also reachable on your LAN (useful for an actual kiosk/tablet device).
- Open **`http://localhost:5183/`** on the kiosk browser.
- Verify the proxy in DevTools → Network: `/api/v1/menu` and `/api/v1/orders` should hit `http://localhost:5183/api/v1/...`, proxied to Kong at `:8003`. The browser never calls `:3000`.

### Simulate offline (dev)

Open DevTools → Network → set to "Offline". The menu falls back to the static local copy and placing an order saves it locally ("queued") instead of failing. Toggle back online to watch queued orders replay to Kong automatically.

### Test gateway (port 8002)

The isolated test gateway runs on `http://127.0.0.1:8002` (not production port 8000). To run the kiosk against it:

```powershell
# from apps/kiosk/
$env:KONG_URL = "http://127.0.0.1:8002"
npm run dev
```

`KONG_URL` is read by `vite.config.js` (Node side; it does **not** need the `VITE_` prefix) and sets the target of the `/api` → Kong proxy. No credentials or tracked environment files are changed.

Before live-menu or image checks against the test gateway, confirm the running kiosk on `:5183` is proxying to the intended gateway: open `http://localhost:5183/api/v1/menu` and compare against `http://127.0.0.1:8002/api/v1/menu`. If `:5183` is occupied by another process or not confirmed to proxy to the test gateway, do not terminate it or silently switch ports — report the blocker.

In DevTools → Network, confirm `/api/v1/menu` (and any product image such as `/api/v1/menu/image/chicken-rice`) hit `http://localhost:5183/api/v1/...`, proxied to the test gateway, and that the browser never calls the adapter (`:3000`) or ERPNext directly.


## 9. Build and preview

```powershell
cd apps/kiosk

# Production build — static output to dist/
npm run build

# Preview the production build locally
npm run preview      # serves dist/ on :5183 (with the /api -> Kong proxy)
```

The build output is static HTML/JS/CSS in `dist/` and can be served by any static host; route `/api/v1` to Kong as described in [Environment configuration](#environment-configuration).

## 10. Testing

Automated unit tests exist under `test/` and run with Node's built-in test runner. `package.json` has no `test` script and no test runner in `devDependencies`, so invoke `node --test` with explicit test-file paths in this environment. The October 31, 2026 run passed 44/44 tests (historical screenshot: `docs/screenshots/test-8-kiosk-unit-tests.png`). The November 3, 2026 run passed 56/56 tests using the explicit command documented below. Passing unit tests does not independently verify live production ERPNext integration or end-to-end order delivery.

What can be verified manually:
1. Menu loads and products render (with Kong running; falls back to the static menu offline).
2. Add items, adjust quantities, remove items; cart dock total updates.
3. Submit an order → confirmation screen with an order number; "Pay at Cashier".
4. Repeat submission → idempotency (same `clientRef`); reject vs unknown behavior.
5. Offline → place order → "queued" → back online → auto-replay.

`src/lib/orderAttempt.js` is pure JavaScript (no React) and is explicitly written to be unit-testable (`attemptReducer`, `classifyError`, `serializeAttempt`/`restoreAttempt`, `newClientRef`).

### Verification of the offline-catalog / image / skeleton changes
- Build: `npm run build` succeeds (static output to `dist/`).
- Unit tests: `node --test test/fallback-menu.test.js test/offline-queue.test.js test/images.test.js test/category-skeleton.test.js` passes 56/56. Coverage includes the 47-item fallback-menu structure, image-source fallback cases, category skeleton layout checks, and offline-queue tests.
- Image mapping: all 47 `LOCAL_IMAGES` entries resolve to an existing file under `public/item-images/` (44 `.jpg`, 3 `.png`: `beefsteak-rice`, `rice-tapa`, `royal`).
- Not verified: live production ERPNext data was not queried (per the worktree boundary). The catalog rests on `docs/erpnext/item-code-reconciliation-v2.md`; descriptions and offline stock are local approximations. The skeleton layout and image fallback scenarios listed in `docs/TESTING.md` were manually checked in a browser. Reduced-motion behavior and responsive layout across multiple viewport sizes were not independently exercised in the browser.

## 11. Local product images

The kiosk serves product images as static assets from `public/item-images/` using root-relative URLs such as `/item-images/chicken-rice.jpg`.

### Mapping
Menu item ids map one-to-one to existing image files in `src/lib/images.js` (`LOCAL_IMAGES`). Every key in that map was verified against the real contents of `public/item-images/` — 47 image files plus a reference `image-dimensions.csv`. Filenames match the canonical ERPNext item codes exactly (per `docs/erpnext/item-code-reconciliation-v2.md`). Extensions: `.jpg` for 44 items, `.png` for `beefsteak-rice`, `rice-tapa`, and `royal`. No image path is ever generated for a nonexistent file.

### Image priority and fallback
The reusable `ProductImage` component (`src/components/ProductImage.jsx`) renders each product image with this priority, and stops permanently on failure (no retry loop):

1. **ERPNext image** — when the live menu supplies an `item.image` URL and it loads, use it.
2. **Local image** — if the ERPNext image is absent or fails to load, try `/item-images/<id>.<ext>` from `LOCAL_IMAGES`.
3. **Category placeholder** — if both sources fail, render the existing `CategoryIcon` for the item's category.

This works offline: fallback menu items have `image: null`, so they resolve straight to their local image (or the category placeholder if an asset is missing). Existing image CSS classes, card dimensions, accessibility (`alt`, `role="img"`), and reduced-motion behavior are preserved. The reusable `ProductImage` component is used by both the active menu product cards and the review-screen product thumbnail, avoiding duplicated image-fallback logic.

## 12. Loading skeletons

Shimmering skeletons reuse the existing `.skeleton` design token (`src/index.css`) and the `skeletonPulse` animation, so no new dependencies were added. Animation is disabled for `prefers-reduced-motion: reduce` and when the kiosk motion toggle is off (`[data-motion="off"]`), so reduced-motion users see static skeletons without a moving shimmer. Every skeleton piece is `aria-hidden`; a single `role="status" aria-label aria-busy` on the loading region conveys status to screen readers instead of announcing each box.

- **Menu screen** — while the menu is loading (no data yet, no error), skeleton product cards replace the "Loading menu…" text. Skeletons never show when there is an error, an empty state, or usable cached/offline (fallback) data.
- **Order review screen** — skeleton line items and ticket summary are defined and gated behind a `loading` prop; they render only if a loading state exists. The review screen currently renders synchronously with available cart data, so no skeleton appears during normal operation (and none is shown indefinitely with usable data).
- **Order confirmation screen** — skeleton ticket content is defined and gated behind a `loading` prop; same behavior as the review screen.

Skeleton styles are scoped to the kiosk screens in `src/kiosk.css` and do not affect other screens. Skeletons never block navigation or modify order/payment behavior.

## 13. Known gaps & incomplete items

- **Offline banner not rendered** — queue mechanics work, but no screen shows a pending-count/offline indicator (`.offline-banner` CSS exists unused).
- **VAT/discounts** — shown informational only; calculated by the server, not the kiosk.
- **Port fallback** — configured port is `5183`; Vite chooses another port if it is in use.

## 14. Troubleshooting

| Problem | Likely cause / fix |
|---------|--------------------|
| `npm ci` fails | 	Read the error output first. Confirm package.json and package-lock.json are synchronized, then retry npm ci. If the lockfile needs updating, use npm install deliberately and review the resulting lockfile changes. Do not delete the lockfile as a routine troubleshooting step. |
| Dev server won't start on :5183 | Another process occupies :5183; Vite will try the next port automatically. Read the URL from the terminal output. |
| Menu blank / empty | Kong unreachable → fallback menu should still render. Check DevTools → Network for `/api/v1/menu` and confirm Kong is on `:8003`. |
| Order submit fails with "Cannot reach the restaurant gateway" | Kong is down or `KONG_URL`/proxy is misconfigured; order is queued locally for replay. |
| `import.meta.env.VITE_API_BASE` is undefined in the browser | Variable missing the `VITE_` prefix, or `.env` not placed at `apps/kiosk/.env` and the server not restarted. |
| Orders duplicate on retry | Should not happen: retries reuse `clientRef`. If duplicates occur, confirm the server treats `clientRef` as idempotency key. |

## 15. Project independence

`apps/kiosk/` is fully independent: it has its own `package.json`, `node_modules`, Vite config, and `dist/`, runs on port `5183`, and every source import resolves within `apps/kiosk/src/` (verified by inspecting imports — nothing references `design-system/`, `shared/`, or `frontend/`). You do not need to build or serve `frontend/` to run the kiosk. The legacy kiosk remains in `frontend/src/features/kiosk/` and is a separate codebase.

## Standalone Kiosk — Sign-Off

| Role | Name | Sign-off |
|---|---|---|
| Kiosk Owner | Kaizen Macaraeg | Approved |
| Lead Tester | Jay Mark Cama | Approved |

### Sign-off Status

- **Kiosk Owner — Kaizen Macaraeg:** Signed off on the standalone kiosk within the scope of the documented tests.
- **Lead Tester — Jay Mark Cama:** Signed off on the test evidence and verification results reviewed.

Sign-off confirms review and acceptance of the standalone kiosk within the scope of the documented tests. Untested scenarios and known limitations remain subject to the existing testing record.
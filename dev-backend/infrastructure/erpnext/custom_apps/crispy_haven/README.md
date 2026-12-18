# `crispy_haven` Frappe application

`crispy_haven` contains restaurant-specific workflow orchestration that standard ERPNext does not provide: the 10-minute unpaid-order expiry, Kitchen acceptance and rejection, per-item KDS checklists, and role-restricted READY and handover transitions. ERPNext remains authoritative for Sales Orders, Stock Reservation Entries, Stock Entries, Payment Entries, Sales Invoices, inventory, and accounting. The Adapter delegates lifecycle mutations to this app and does not create schema or financial documents.

## App-owned extensions

- **Sales Order custom fields** store the client idempotency reference, restaurant status and expiry, Kitchen actor/rejection details, and links to the Payment Attempt, Material Issue, and Sales Invoice. The standard Sales Order remains the order record and ERPNext's standard status is not repurposed.
- **Kitchen Checklist Item** stores required per-Sales-Order-Item preparation state in the database. Standard ERPNext does not provide this persistent per-item KDS checklist. The app rejects READY until each order item has at least one required checklist and all required tasks are complete.
- **Payment Attempt** stores idempotency, actor, payment outcome, and Card/E-Wallet simulation metadata. It is not a payment ledger. Card and E-Wallet are explicitly simulated payment methods; no real provider settlement or callback is implemented.
- **Stock Entry custom links** associate a Material Issue and its rows with the source Sales Order and Sales Order Items. They provide traceability and support duplicate-acceptance protection without replacing ERPNext Stock Entry or Stock Ledger behavior.
- **Sales Order and Stock Entry guards** reject unauthorized status changes, item edits after Kitchen acceptance, and cancellation or duplicate stock issues that bypass the app workflow.

No Restaurant Order or duplicate order-line DocType is created: Sales Order and Sales Order Item already provide those standard records. The custom workflow exists only for requirements without a safe standard equivalent; it calls standard ERPNext controllers and APIs for order submission, reservations, payment, stock deduction, invoicing, and advance allocation.

## Workflow responsibilities

1. The Kiosk submits a standard Sales Order with a unique client reference. ERPNext reserves stock at submission; the order receives a fixed 10-minute unpaid expiry.
2. The Cashier records payment through a standard submitted Payment Entry against the Sales Order. Maya QR creates only a marked simulated Payment Attempt in an explicitly isolated demo environment and never claims financial settlement.
3. Before Kitchen acceptance, Cashier item changes on paid orders must preserve the payable total; an identical retry is a no-op. Kitchen Staff may accept only a paid order (or an isolated demo order). Acceptance releases that order's reservation in the same transaction before submitting one standard Material Issue, then creates a standard Sales Invoice with `update_stock` disabled. Real payments allocate only the order's own advance; simulated invoices do not consume unrelated advances. A later invoice failure rolls back both the stock issue and reservation release.
4. Kitchen Staff update persisted checklist items. The app blocks `Ready` until all required checks are complete. READY is terminal for Kitchen preparation.
5. Only a Cashier may complete a READY order, after the Sales Invoice is submitted and the advance is fully allocated. Kitchen rejection records its reason and actor, then cancels the underlying Sales Order. Unpaid expiry and eligible Cashier voiding release active reservations through the app-owned internal helper before cancelling the Sales Order. Advances left unmatched by cancellation remain in ERPNext for manual reconciliation.
6. Only a Cashier may issue a **full refund for a completed order**. The app creates an ERPNext Sales Invoice return (credit note) and a matching submitted Payment Entry, requires a reason, binds retries to an idempotency key and Cashier identity, and records the audit event. Partial refunds, refunds before completion, automatic stock restocking, Cash Drawer software/hardware, and real Card/E-Wallet provider calls are not supported. Card and E-Wallet refunds are explicitly simulated in isolated demonstration environments; cash refunds require the Cashier to return cash physically.

The Cashier role may read and create draft Sales Invoices only as needed by the standard ERPNext return mapper; it cannot write, submit, cancel, or delete Sales Invoices. Refund submission is performed only by the validated server-side workflow after checking Cashier identity, completed-order state, original advance allocation, and full-refund confirmation.

The Frappe database row lock serializes payment, expiry, acceptance, refunds, and other order mutations. The Adapter's Redis lock is an additional coordination layer, not the source of truth. Repeated identical modifications return the current order without a second event or reservation cycle; repeated acceptance returns the already-linked workflow result instead of creating another stock issue.

Current live configuration, route, scheduler, and deployment evidence is maintained in [docs/OPERATIONS-REMEDIATION.md](../../../../../docs/OPERATIONS-REMEDIATION.md).

## Stock Reservation Entry authorization boundary

Cashier and Kitchen Staff retain their existing application roles and do not receive direct Stock Reservation Entry write, create, submit, cancel, or delete permissions. The public order APIs still validate the actor, Frappe session, order state, and idempotency before invoking internal lifecycle work.

The internal `_cancel_active_order_stock_reservations(order)` helper queries only active Stock Reservation Entries whose `voucher_type` is `Sales Order` and whose `voucher_no` matches the target order. `_cancel_order_stock_reservations()` sets `ignore_permissions` only on each reservation document while calling its `cancel()` method, restores the original flag in `finally`, and updates the Sales Order's reserved quantity under a narrowly scoped order flag. It does not globally disable Frappe permissions.

Expiry, cashier void, kitchen rejection without an advance, and order modification use this helper before generic Sales Order cancellation or item replacement. Kitchen rejection with an advance continues to use the existing reservation reconciliation path. The existing `Crispy Haven Adapter Service` DocPerm rows were not changed; their broad SRE permissions remain a separate least-privilege review item.

Scheduled expiry creates a per-order database savepoint. If a candidate fails during reservation release or Sales Order cancellation, the scheduler rolls back that candidate before logging and re-raising the error. The job must not be manually run or caught up against the live development site while overdue orders are present.

## End-to-end business, payment, and inventory flow

The repository-level process diagram is maintained in [docs/business-inventory-payment-flow.mmd](../../../../../docs/business-inventory-payment-flow.mmd) and rendered in the root README. It is a logical workflow diagram, not evidence that a live payment or separate-machine deployment has passed.

### Order and reservation lifecycle

1. The Kiosk sends an order with a client-generated idempotency reference through Kong to the Node Adapter.
2. The Adapter validates the request and delegates business mutations to the Frappe custom app.
3. The app creates and submits a standard ERPNext Sales Order. With `reserve_stock` enabled, ERPNext creates Stock Reservation Entries for the order's required stock.
4. The app records the unpaid expiry timestamp using the ten-minute TTL. The expiry timestamp and restaurant status are app-owned Sales Order custom fields; the Sales Order itself remains the authoritative order record.
5. Repeated requests with the same idempotency reference return the existing order rather than creating another Sales Order or another reservation cycle.

### Payment and accounting

- **Cash:** the Cashier's authenticated Frappe session invokes the payment API. A standard ERPNext Payment Entry is created and submitted against the Sales Order. The app preserves the Payment Attempt/idempotency and accounting references; it does not create a parallel cash ledger.
- **Card demonstration:** the Card result is simulated only when the Frappe site explicitly declares demo mode and the isolated environment. The configured success/failure scenario is server-side. A Payment Attempt is not itself a Payment Entry or proof of external settlement.
- **E-Wallet demonstration:** QR creation and status polling require the isolated-demo flags, the configured Adapter service identity, and a server-side capability secret of at least 32 bytes. The secret remains in Frappe site configuration; only a scoped per-attempt capability may be returned for the demo flow. Kong's status route is additive and rate-limited. No live provider callback or real settlement is implemented.
- **Unknown outcome:** an attempt marked Outcome Unknown must be reconciled before any retry. Never blindly retry a payment whose accounting result is uncertain.
- **Non-isolated sites:** Card/E-Wallet simulation must reject when demo mode is false or the environment is not explicitly isolated.

### Kitchen acceptance and inventory movement

1. Kitchen Staff can accept only an eligible paid order or a specifically permitted isolated demonstration order.
2. The app releases the target Sales Order's active reservation inside the transaction, then creates and submits one standard ERPNext Material Issue against the configured warehouse. The Material Issue is the stock-ledger movement that decreases on-hand inventory.
3. The app creates a standard Sales Invoice with `update_stock` disabled so stock is not deducted a second time.
4. Advance allocation is restricted to the order's own valid advance. Demo invoices do not consume unrelated customer advances.
5. If invoice submission or a later step fails, the transaction must roll back the stock issue and reservation changes together. Duplicate acceptance returns the already-linked workflow result rather than creating another issue.

### Replenishment and expiry

- **Replenishment:** supplier receipts are recorded through standard ERPNext Purchase Receipts. Submitted receipts increase warehouse stock through the ERPNext stock ledger. Do not seed operational inventory by directly editing bin quantities or creating synthetic stock on the live site.
- **Unpaid expiry:** the Frappe scheduler registers `expire_unpaid_orders` every minute. The method selects submitted Sales Orders still marked Awaiting Payment whose UTC expiry timestamp is due and which have no unresolved payment attempt. The ten-minute TTL is enforced server-side.
- **Reservation release:** expiry, Cashier void, Kitchen rejection without an advance, and order modification use the app-owned `_cancel_active_order_stock_reservations(order)` helper. It selects only active Stock Reservation Entries belonging to the target Sales Order. The lower-level helper scopes `ignore_permissions` to each reservation document's cancel call and restores the original flag immediately.
- **Authorization:** public API methods retain actor/session/role/order-state checks. Cashier and Kitchen Staff do not receive direct Stock Reservation Entry mutation permissions. The helper is an internal workflow boundary, not a public permission bypass.
- **Failure handling:** scheduled expiry uses a per-order savepoint; a failed candidate is rolled back before the exception is logged and re-raised. Repeated expiry/cancel attempts must be idempotent.

### Data ownership and trust boundaries

| Layer | Responsibility | Authoritative? |
|---|---|---|
| Browser apps | User interaction and display | No |
| Kong | Routing, rate limiting, upstream selection | No |
| Node Adapter | API orchestration, validation, locks, Frappe integration | No |
| Crispy Haven custom app | Restaurant workflow and authorization rules | Workflow authority, not a separate ledger |
| ERPNext documents | Sales Orders, Payment Entries, Sales Invoices, Stock Entries, reservations, Purchase Receipts | Yes — business records |
| MariaDB | Persistence for ERPNext/Frappe documents and stock/accounting ledgers | Yes — durable database |
| Redis | Cache, job queue, operational locks | No |

The existing Adapter Service role's broad Stock Reservation Entry permissions were not changed during the remediation. They remain a separate least-privilege review item; they are not a reason to grant SRE permissions to Cashier or Kitchen Staff.

## Installation, configuration, and compatibility

The app requires ERPNext and HRMS and is installed/migrated with the Frappe bench image used by backend, workers, and scheduler. Its repeatable install/migrate hook creates the app's custom fields and roles, permits only the explicitly controlled submitted-item edits, and enables ERPNext's standard stock-reservation feature. Future Kiosk order creation must still set the standard Sales Order `reserve_stock` field.

The operational site configuration command is:

```powershell
scripts/infra/configure-operational-site.ps1
```

It configures the `Main-Kitchen CH` operational warehouse and `UTC` site timezone. It retains required structural/default warehouses and refuses to disable unused leaf warehouses when ERPNext records still reference them. Do not treat this configuration routine as runtime verification; verify the resulting records and effective timezone independently. Do not run it against a shared or operational site without the separate warehouse-configuration authorization.

The repository's canonical test/deployment pin is ERPNext image `v16.36.0` (runtime Frappe `16.35.0`, ERPNext `16.36.0`) and HRMS `16.20.1` at commit `6f5ac249283f6fa1013fd5616f3d95f686ba7bb2`. The live development Frappe stack observed on 2026-12-18 instead reports Frappe `16.65.0`, ERPNext `16.63.0`, and HRMS `16.60.3`; treat this as deployment-version drift and do not silently rewrite the canonical pin. `crispy_haven` is installed in its own bench app directory and must not edit, replace, copy over, or monkey-patch Frappe, ERPNext, HRMS, or other upstream app source. It uses app-owned DocTypes and Custom Field metadata plus the reviewed `doc_events` and scheduler hooks declared in `hooks.py`; these are supported site-level extensions, not edits to upstream source files. Any required upstream source change must be handled in a separately reviewed and authorized upstream fork, never as a hidden `crispy_haven` patch.

Set `UNPAID_ORDER_TTL_MINUTES=10`, `ERPNEXT_WAREHOUSE=Main-Kitchen CH`, and leave `CH_INFRASTRUCTURE_ONLY=true` until the Milestone 3 acceptance gate is met. The isolated demonstration site `site1.local` is separately configured with `crispy_haven_demo_mode=true`, `crispy_haven_demo_environment=isolated`, `crispy_haven_demo_payment_scenario=success`, and `crispy_haven_demo_adapter_user=shared-live-adapter@example.test`. Its random 64-byte capability secret is stored only in the site configuration and must never be copied to frontend variables, logs, screenshots, or Git. The Adapter API key owner was verified without displaying the credential. No Card or E-Wallet payment was initiated during remediation. Cash/Card/E-Wallet Payment Entries also require the corresponding ERPNext Mode of Payment company account configuration. In an explicitly isolated test site only, Cashier may apply the configured 20% Senior/PWD discount to the VAT-exclusive base, exempt that sale from VAT, and record the result on the Payment Attempt and Sales Invoice using standard ERPNext discount fields plus app-owned audit fields. A Cashier must inspect the original ID and explicitly attest to that check; the system validates its format, not its authenticity. ERPNext independently calculates the payable amount, binds the ID and attestation to payment idempotency, uses the discounted amount for cash/Card/E-Wallet advances, and rejects orders that already contain tax rows or item tax templates. The client preview is not authoritative. This isolated implementation is not production or legal-compliance approval; non-`NONE` discounts remain unavailable outside the isolated test environment. The demo flag alone is insufficient: the Frappe site must separately declare `crispy_haven_demo_mode=true` and `crispy_haven_demo_environment=isolated`.

## Verification status

Source changes and frontend/Adapter builds are not proof of ERPNext transaction behavior. Frappe/ERPNext system time must be configured as UTC; persisted timestamps and event instants must be UTC. Timestamp API fields use ISO 8601 UTC strings ending in `Z`; date-only ERPNext fields remain `YYYY-MM-DD`. Frontends interpret timezone-less Frappe datetime strings as UTC and display instants in `Asia/Manila`; date-only values are displayed without timezone conversion. Before enabling workflows, run migrations and controlled tests on an isolated Frappe site to verify warehouse/timezone configuration, Payment Entry allocation and cancellation, Material Issue/reservation reconciliation, full-refund credit-note and Payment Entry reconciliation, transaction rollback, expiry/payment races, and duplicate/concurrent acceptance. Synthetic inventory may be seeded only in disposable testing environments, using submitted ERPNext stock transactions; never seed production/opening stock. Do not create real payment documents for tests. Milestone 3 / Phase 2 was formally accepted by the project leader on December 3, 2026. Its accepted source revision has not been recovered, so verification of current source must not be presented as proof of historical source provenance or as reopening M3 acceptance.

The app's integration tests reuse the existing `_Test Price List`; they must not import `erpnext.tests.utils` or ERPNext test modules during discovery because those imports run global test-data bootstrap on the persistent site. Maya demo invoices explicitly skip advance allocation so unrelated customer advances remain available for manual reconciliation.

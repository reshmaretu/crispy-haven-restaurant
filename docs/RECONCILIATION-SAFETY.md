# Reconciliation safety boundary

## Current policy

Payment and kitchen-acceptance reconciliation endpoints remain **disabled for all users** until the owner approves a least-privilege reconciliation role and the evidence-handling process. The code intentionally keeps APPROVED_RECONCILIATION_ROLES empty. Do not add Cashier, Kitchen Staff, Application Admin, Administrator, or System Manager to this policy. No new role or user was created as part of this remediation.

## Payment reconciliation integrity

The backend now rejects a reconciliation attempt unless:

- The Sales Order is submitted and remains Awaiting Payment, except an already-confirmed attempt may be replay-verified without moving an order backwards.
- The Payment Attempt is a non-simulated Cash attempt in an eligible unresolved state. Simulated Card/E-Wallet, Expired, Cancelled, Simulated, and other terminal attempts cannot be reclassified as a real advance.
- The order itself is not marked as a demo payment.
- The Payment Entry is submitted, Receive, for the same customer and company, uses the same Cash Mode of Payment and configured Cash account, is not marked as a demo Payment Entry, and matches the attempt and durable operation identity.
- Paid amount and received amount exactly match the attempt amount, and the Sales Order allocation exactly matches the required advance.

A replay of a confirmed payment does not set a Rejected, Voided, Expired, Preparing, Ready, or Completed order back to Awaiting Kitchen. Existing progression is preserved.

## Kitchen-acceptance reconciliation integrity

Acceptance reconciliation now requires a submitted Sales Order still in Awaiting Kitchen. An authoritative confirmation is accepted only when the acceptance status is Outcome Unknown. It verifies the operation-keyed submitted Material Issue and Sales Invoice against the order. It cannot move Rejected, Expired, Voided, Preparing, Ready, or Completed orders back to Preparing.

When reconciliation reaches an evidence/document-mismatch branch, it writes the audit event and commits it before returning the error, so that rejection evidence is not discarded by request rollback. Early state-guard denials fail before any mutation.

## Payment demo boundary

The E-Wallet phone page is a simulated demonstration only. It does not call Maya, GCash, QRPH, a bank, or a card provider and does not represent provider settlement. The backend chooses the demo outcome; the phone page only polls the backend. Simulated attempts and demo Payment Entries are never eligible for real Cash reconciliation.

## Verification evidence

The following test modules passed in the disposable Laptop A audit site after copying the current source and tests into its isolated backend container:

- test_decision94_reconciliation.py — 38 tests passed.
- test_payment_attempt_api.py — 28 tests passed.
- test_payment_operation_helpers.py — 7 tests passed.

Total: 73 tests passed. Python compilation passed in the disposable container. These are isolated test results, not a redeployment or live-stack acceptance. Laptop B and Laptop C have not been changed by these tests.

## Remaining approval gate

Before enabling either reconciliation route, the owner must approve:

1. A dedicated least-privilege role and the designated reconciliation user.
2. The authoritative source and acceptable reference format for payment and kitchen evidence.
3. Who may confirm an advance, who may confirm kitchen acceptance, and the required audit/notification process.
4. A documented resolution path for a paid order rejected by the Kitchen, including advance void/refund handling.

Until those decisions are approved and the live isolated test evidence is reviewed, leave the reconciliation routes disabled.

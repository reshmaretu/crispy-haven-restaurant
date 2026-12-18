import hashlib
import json
from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.api import (
    SIMULATION_LABEL,
    _configured_demo_payment_result,
    _demo_attempt_expiry,
    _demo_capability,
    _finalize_payment_entry,
    _get_demo_payment_account,
    _resolve_demo_payment_attempt,
    _require_demo_adapter_service,
    _submit_payment_entry_operation,
    _verify_demo_capability,
    cancel_payment_attempt,
    get_demo_payment_attempt_status,
    get_demo_payment_qr_payload,
    record_payment,
    submit_demo_payment_result,
    start_payment_attempt,
)


class TestPaymentAttemptApi(TestCase):
    def tearDown(self):
        frappe.db.rollback()

    def test_demo_capability_is_reproducible_without_storing_plaintext(self):
        attempt = frappe._dict({
            "name": "PA-DEMO-001",
            "status": "Pending",
            "demo_expires_at_utc": "2099-01-01T00:00:00Z",
        })
        with patch.object(
            frappe,
            "conf",
            frappe._dict({"crispy_haven_demo_capability_secret": "t" * 32}),
        ):
            first = _demo_capability(attempt)
            second = _demo_capability(attempt)
            attempt.demo_capability_hash = hashlib.sha256(first.encode("utf-8")).hexdigest()

            self.assertEqual(first, second)
            self.assertEqual(len(first), 64)
            self.assertNotEqual(attempt.demo_capability_hash, first)
            _verify_demo_capability(attempt, first)
            with self.assertRaises(frappe.PermissionError):
                _verify_demo_capability(attempt, "f" * 64)

    def test_confirmed_payment_retry_does_not_duplicate_confirmation_event(self):
        attempt = frappe._dict({
            "name": "PA-CONFIRMED-001",
            "status": "Confirmed",
            "is_simulated": 0,
            "payment_method": "Cash",
            "amount": 10,
            "accounting_operation_id": "operation-001",
            "accounting_retry_count": 0,
            "save": Mock(),
        })
        order = frappe._dict({
            "name": "SO-CONFIRMED-001",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Kitchen",
            "custom_ch_demo_payment": 0,
            "customer": "Walk-in Kiosk Customer",
            "company": "Crispy Haven - CH",
            "db_set": Mock(),
        })
        payment_entry = frappe._dict({
            "name": "PE-CONFIRMED-001",
            "docstatus": 1,
            "payment_type": "Receive",
            "party_type": "Customer",
            "party": order.customer,
            "company": order.company,
            "mode_of_payment": "Cash",
            "paid_to": "Cash - CH",
            "custom_ch_demo_payment": 0,
            "custom_ch_payment_attempt": attempt.name,
            "custom_ch_payment_operation_key": "operation-001:0",
            "paid_amount": 10,
            "received_amount": 10,
        })
        with (
            patch("crispy_haven.api._get_payment_account", return_value="Cash - CH"),
            patch("crispy_haven.api._payment_entry_sales_order_allocation", return_value=10),
            patch("crispy_haven.api._record_event") as record_event,
            patch("crispy_haven.api._serialize_payment_attempt", return_value={"status": "Confirmed"}),
        ):
            result = _finalize_payment_entry(
                attempt,
                order,
                payment_entry,
                "cashier@example.test",
            )

        self.assertEqual(result["status"], "Confirmed")
        record_event.assert_not_called()

    def test_payment_lock_conflict_is_a_validation_error_before_attempt_creation(self):
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch(
                "crispy_haven.api._lock_sales_order",
                side_effect=frappe.QueryDeadlockError("record changed during expiry"),
            ),
            patch("crispy_haven.api._make_payment_attempt") as make_attempt,
        ):
            with self.assertRaisesRegex(
                frappe.ValidationError,
                "The order changed while payment was being submitted",
            ):
                record_payment(
                    "SO-EXPIRING-001",
                    "Cash",
                    "payment-expiry-lock-001",
                    "cashier@example.test",
                    cash_tendered=10,
                    cash_received_confirmed=True,
                )

        make_attempt.assert_not_called()

    def test_demo_adapter_callback_requires_configured_non_administrator_identity(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "demo-adapter@example.test"
            with patch.object(
                frappe,
                "conf",
                frappe._dict({"crispy_haven_demo_adapter_user": "demo-adapter@example.test"}),
            ), patch(
                "crispy_haven.api.frappe.get_roles",
                return_value=["Crispy Haven Adapter Service"],
            ):
                self.assertEqual(_require_demo_adapter_service(), "demo-adapter@example.test")
                frappe.session.user = "Administrator"
                with self.assertRaises(frappe.PermissionError):
                    _require_demo_adapter_service()
        finally:
            frappe.session.user = previous

    def test_demo_adapter_service_rejects_privileged_or_human_actor_roles(self):
        previous = frappe.session.user
        try:
            frappe.session.user = "demo-adapter@example.test"
            for forbidden_role in (
                "System Manager",
                "Restaurant Admin / Manager",
                "Cashier",
                "Kitchen Staff",
            ):
                with (
                    patch.object(
                        frappe,
                        "conf",
                        frappe._dict({
                            "crispy_haven_demo_adapter_user": "demo-adapter@example.test"
                        }),
                    ),
                    patch(
                        "crispy_haven.api.frappe.get_roles",
                        return_value=["Crispy Haven Adapter Service", forbidden_role],
                    ),
                ):
                    with self.assertRaises(frappe.PermissionError):
                        _require_demo_adapter_service()
        finally:
            frappe.session.user = previous

    def test_attempt_expiry_is_capped_by_order_expiry(self):
        order_expiry = datetime.now(timezone.utc) + timedelta(minutes=3)
        order = frappe._dict({
            "custom_ch_expires_at_utc": order_expiry.isoformat().replace("+00:00", "Z")
        })

        result = datetime.fromisoformat(_demo_attempt_expiry(order).replace("Z", "+00:00"))

        self.assertLessEqual(result, order_expiry)
        self.assertGreater(result, datetime.now(timezone.utc))

    def test_card_attempt_starts_pending_and_does_not_create_financial_documents(self):
        order = frappe._dict({
            "name": "SO-DEMO-001",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "custom_ch_expires_at_utc": (
                datetime.now(timezone.utc) + timedelta(minutes=8)
            ).isoformat().replace("+00:00", "Z"),
            "grand_total": 10,
            "currency": "PHP",
            "precision": Mock(return_value=2),
            "db_set": Mock(),
        })
        attempt = frappe._dict({
            "name": "PA-DEMO-001",
            "sales_order": order.name,
            "payment_method": "Card",
            "status": "Pending",
            "amount": 10,
            "cash_tendered": 0,
            "change_due": 0,
            "currency": "PHP",
            "payment_entry": None,
            "is_simulated": 1,
            "demo_expires_at_utc": None,
            "save": Mock(),
        })
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._is_expired", return_value=False),
            patch("crispy_haven.api._expire_pending_demo_attempts"),
            patch("crispy_haven.api._has_unresolved_payment_attempt", return_value=False),
            patch("crispy_haven.api._has_active_demo_payment_attempt", return_value=False),
            patch("crispy_haven.api.frappe.db.get_value", return_value=None),
            patch("crispy_haven.api._make_payment_attempt", return_value=attempt) as make_attempt,
        ):
            result = start_payment_attempt(
                order.name,
                "Card",
                "demo-payment-001",
                "cashier@example.test",
            )

        self.assertEqual(result["payment_status"], "Pending")
        self.assertTrue(result["simulated"])
        self.assertFalse(result["financial_settlement"])
        self.assertFalse(result["replayed"])
        self.assertEqual(attempt.demo_expires_at_utc, result["expires_at_utc"])
        self.assertEqual(make_attempt.call_args.kwargs["status"], "Pending")
        self.assertEqual(make_attempt.call_args.kwargs["is_simulated"], 1)
        order.db_set.assert_called_once()

    def test_identical_pending_attempt_replays_for_the_same_idempotency_key(self):
        order = frappe._dict({
            "name": "SO-DEMO-REPLAY",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "grand_total": 10,
            "currency": "PHP",
            "precision": Mock(return_value=2),
        })
        previous = frappe._dict({
            "name": "PA-DEMO-REPLAY",
            "sales_order": order.name,
            "payment_method": "Card",
            "status": "Pending",
            "is_simulated": 1,
            "request_fingerprint": "same-request",
        })
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._is_expired", return_value=False),
            patch("crispy_haven.api._payment_request_fingerprint", return_value="same-request"),
            patch("crispy_haven.api.frappe.db.get_value", return_value=previous),
            patch("crispy_haven.api._demo_attempt_expired", return_value=False),
            patch(
                "crispy_haven.api._serialize_demo_attempt",
                return_value={"payment_status": "Pending"},
            ),
            patch("crispy_haven.api._make_payment_attempt") as make_attempt,
        ):
            result = start_payment_attempt(
                order.name,
                "Card",
                "demo-payment-replay-001",
                "cashier@example.test",
            )

        self.assertTrue(result["replayed"])
        self.assertEqual(result["payment_status"], "Pending")
        make_attempt.assert_not_called()

    def test_qr_payload_is_order_scoped_stable_and_only_returns_the_active_capability(self):
        order = frappe._dict({"name": "SO-DEMO-QR"})
        attempt = frappe._dict({
            "name": "PA-DEMO-QR",
            "sales_order": order.name,
            "payment_method": "E-Wallet",
            "status": "Pending",
            "is_simulated": 1,
            "demo_expires_at_utc": "2026-12-05T16:00:00Z",
        })
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._demo_attempt_expired", return_value=False),
            patch("crispy_haven.api._demo_capability", return_value="a" * 64),
            patch("crispy_haven.api._verify_demo_capability") as verify_capability,
        ):
            first = get_demo_payment_qr_payload(order.name, attempt.name, "cashier@example.test")
            second = get_demo_payment_qr_payload(order.name, attempt.name, "cashier@example.test")

        self.assertEqual(first, second)
        self.assertEqual(first["expires_at_utc"], attempt.demo_expires_at_utc)
        self.assertEqual(
            json.loads(first["qr_payload"]),
            {"attemptId": attempt.name, "capability": "a" * 64},
        )
        self.assertEqual(verify_capability.call_count, 2)

    def test_qr_payload_rejects_a_resolved_attempt(self):
        order = frappe._dict({"name": "SO-DEMO-QR"})
        attempt = frappe._dict({
            "name": "PA-DEMO-QR",
            "sales_order": order.name,
            "payment_method": "E-Wallet",
            "status": "Simulated",
            "is_simulated": 1,
        })
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._demo_capability") as create_capability,
        ):
            with self.assertRaises(frappe.ValidationError):
                get_demo_payment_qr_payload(order.name, attempt.name, "cashier@example.test")

        create_capability.assert_not_called()

    def test_idempotency_key_reuse_for_a_different_request_is_rejected(self):
        order = frappe._dict({
            "name": "SO-DEMO-DUPLICATE",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "grand_total": 10,
            "currency": "PHP",
            "precision": Mock(return_value=2),
        })
        previous = frappe._dict({
            "name": "PA-DEMO-DUPLICATE",
            "sales_order": order.name,
            "payment_method": "Card",
            "status": "Pending",
            "is_simulated": 1,
            "request_fingerprint": "original-request",
        })
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._is_expired", return_value=False),
            patch("crispy_haven.api._payment_request_fingerprint", return_value="different-request"),
            patch("crispy_haven.api.frappe.db.get_value", return_value=previous),
            patch("crispy_haven.api._make_payment_attempt") as make_attempt,
        ):
            with self.assertRaises(frappe.ValidationError):
                start_payment_attempt(
                    order.name,
                    "Card",
                    "demo-payment-duplicate-001",
                    "cashier@example.test",
                )

        make_attempt.assert_not_called()

    def test_expired_pending_attempt_is_not_replayed_as_active(self):
        order = frappe._dict({
            "name": "SO-DEMO-EXPIRED-ATTEMPT",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "grand_total": 10,
            "currency": "PHP",
            "precision": Mock(return_value=2),
        })
        previous = frappe._dict({
            "name": "PA-DEMO-EXPIRED-ATTEMPT",
            "sales_order": order.name,
            "payment_method": "Card",
            "status": "Pending",
            "is_simulated": 1,
            "request_fingerprint": "same-request",
        })
        expired = frappe._dict({"status": "Expired"})
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._is_expired", return_value=False),
            patch("crispy_haven.api._payment_request_fingerprint", return_value="same-request"),
            patch("crispy_haven.api.frappe.db.get_value", return_value=previous),
            patch("crispy_haven.api._demo_attempt_expired", return_value=True),
            patch("crispy_haven.api._expire_demo_attempt") as expire_attempt,
            patch("crispy_haven.api.frappe.get_doc", return_value=expired),
            patch(
                "crispy_haven.api._serialize_payment_attempt",
                return_value={"payment_status": "Expired"},
            ),
            patch("crispy_haven.api._make_payment_attempt") as make_attempt,
        ):
            result = start_payment_attempt(
                order.name,
                "Card",
                "demo-payment-expired-001",
                "cashier@example.test",
            )

        self.assertTrue(result["replayed"])
        self.assertEqual(result["payment_status"], "Expired")
        expire_attempt.assert_called_once_with(previous.name)
        make_attempt.assert_not_called()

    def test_cancel_pending_attempt_revokes_its_demo_capability(self):
        order = frappe._dict({"name": "SO-DEMO-CANCEL"})
        attempt = frappe._dict({
            "name": "PA-DEMO-CANCEL",
            "sales_order": order.name,
            "is_simulated": 1,
            "status": "Pending",
            "demo_capability_hash": "capability-hash",
            "save": Mock(),
        })
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._demo_attempt_expired", return_value=False),
            patch("crispy_haven.api._record_event") as record_event,
            patch(
                "crispy_haven.api._serialize_payment_attempt",
                return_value={"status": "Cancelled"},
            ),
        ):
            result = cancel_payment_attempt(
                order.name,
                attempt.name,
                "cashier@example.test",
            )

        self.assertEqual(result["status"], "Cancelled")
        self.assertEqual(attempt.status, "Cancelled")
        self.assertIsNone(attempt.demo_capability_hash)
        attempt.save.assert_called_once()
        record_event.assert_called_once()

    def test_demo_callback_rejects_a_revoked_capability_before_cancelled_state(self):
        order = frappe._dict({"name": "SO-DEMO-CANCEL"})
        attempt = frappe._dict({
            "name": "PA-DEMO-CANCEL",
            "sales_order": order.name,
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Cancelled",
            "demo_capability_hash": None,
        })
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch(
                "crispy_haven.api.frappe.db.get_value",
                side_effect=[order.name, None],
            ),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
        ):
            with self.assertRaises(frappe.PermissionError):
                submit_demo_payment_result(attempt.name, "revoked-capability")

    def test_public_demo_status_is_read_only_for_an_expired_attempt(self):
        attempt = frappe._dict({
            "name": "PA-DEMO-STATUS-EXPIRED",
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Pending",
        })
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt) as get_doc,
            patch("crispy_haven.api._demo_capability", return_value="a" * 64),
            patch("crispy_haven.api._demo_attempt_expired", return_value=True),
            patch("crispy_haven.api._expire_demo_attempt") as expire_attempt,
            patch("crispy_haven.api.frappe.db.commit") as commit,
        ):
            result = get_demo_payment_attempt_status(attempt.name, "a" * 64)

        self.assertEqual(result, {"state": "EXPIRED"})
        get_doc.assert_called_once_with("Payment Attempt", attempt.name)
        expire_attempt.assert_not_called()
        commit.assert_not_called()

    def test_public_demo_status_reports_an_order_paid_by_another_attempt(self):
        attempt = frappe._dict({
            "name": "PA-DEMO-STATUS-PAID",
            "sales_order": "SO-DEMO-STATUS-PAID",
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Pending",
        })
        order = frappe._dict({
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Kitchen",
        })
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api.frappe.get_doc", side_effect=[attempt, order]),
            patch("crispy_haven.api._demo_capability", return_value="b" * 64),
            patch("crispy_haven.api._demo_attempt_expired", return_value=False),
        ):
            result = get_demo_payment_attempt_status(attempt.name, "b" * 64)

        self.assertEqual(result, {"state": "ORDER_PAYMENT_RECORDED"})

    def test_public_demo_status_rejects_an_invalid_capability(self):
        attempt = frappe._dict({
            "name": "PA-DEMO-STATUS-INVALID",
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Pending",
        })
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._demo_capability", return_value="c" * 64),
        ):
            with self.assertRaises(frappe.PermissionError):
                get_demo_payment_attempt_status(attempt.name, "d" * 64)

    def test_demo_callback_uses_the_server_configured_result(self):
        order = frappe._dict({"name": "SO-DEMO-RESULT"})
        attempt = frappe._dict({
            "name": "PA-DEMO-RESULT",
            "sales_order": order.name,
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Pending",
            "demo_capability_hash": hashlib.sha256(b"valid-capability").hexdigest(),
            "actor_user": "cashier@example.test",
        })
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api.frappe.db.get_value", return_value=order.name),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._demo_attempt_expired", return_value=False),
            patch("crispy_haven.api._verify_demo_capability"),
            patch(
                "crispy_haven.api._configured_demo_payment_result",
                return_value="FAILURE",
            ),
            patch("crispy_haven.api._resolve_demo_payment_attempt") as resolve_attempt,
        ):
            submit_demo_payment_result(attempt.name, "valid-capability")

        resolve_attempt.assert_called_once_with(
            order,
            attempt,
            "FAILURE",
            "cashier@example.test",
        )

    def test_demo_callback_expires_and_rejects_an_expired_pending_attempt(self):
        order = frappe._dict({"name": "SO-DEMO-EXPIRED"})
        attempt = frappe._dict({
            "name": "PA-DEMO-EXPIRED",
            "sales_order": order.name,
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Pending",
        })
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api.frappe.db.get_value", return_value=order.name),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._demo_attempt_expired", return_value=True),
            patch("crispy_haven.api._expire_demo_attempt") as expire_attempt,
            patch("crispy_haven.api.frappe.db.commit") as commit,
            patch("crispy_haven.api._verify_demo_capability") as verify_capability,
        ):
            with self.assertRaisesRegex(frappe.ValidationError, "expired"):
                submit_demo_payment_result(attempt.name, "expired-capability")

        expire_attempt.assert_called_once_with(attempt.name)
        commit.assert_called_once()
        verify_capability.assert_not_called()

    def test_demo_callback_exact_retry_replays_without_reselecting_the_scenario(self):
        order = frappe._dict({"name": "SO-DEMO-RESULT"})
        capability = "valid-capability"
        attempt = frappe._dict({
            "name": "PA-DEMO-RESULT",
            "sales_order": order.name,
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Simulated",
            "demo_capability_hash": hashlib.sha256(capability.encode("utf-8")).hexdigest(),
            "demo_expires_at_utc": "2026-12-05T16:00:00Z",
            "actor_user": "cashier@example.test",
        })
        expected = {
            "payment_attempt": attempt.name,
            "payment_status": "Simulated",
            "simulated": True,
            "resolved_at_utc": "2026-12-05T15:59:00Z",
        }
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api.frappe.db.get_value", return_value=order.name),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._demo_attempt_expired", return_value=False),
            patch("crispy_haven.api._verify_demo_capability") as verify_capability,
            patch("crispy_haven.api._configured_demo_payment_result") as select_scenario,
            patch("crispy_haven.api._serialize_demo_attempt", return_value=expected),
            patch("crispy_haven.api._resolve_demo_payment_attempt") as resolve_attempt,
        ):
            result = submit_demo_payment_result(attempt.name, capability)

        self.assertEqual(result, expected)
        verify_capability.assert_called_once_with(attempt, capability)
        select_scenario.assert_not_called()
        resolve_attempt.assert_not_called()

    def test_demo_callback_rejects_a_capability_bound_to_another_attempt_as_conflict(self):
        order = frappe._dict({"name": "SO-DEMO-RESULT"})
        attempt = frappe._dict({
            "name": "PA-DEMO-RESULT",
            "sales_order": order.name,
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Pending",
            "demo_capability_hash": hashlib.sha256(b"current-capability").hexdigest(),
        })
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch(
                "crispy_haven.api.frappe.db.get_value",
                side_effect=[order.name, "PA-OTHER"],
            ),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._demo_attempt_expired", return_value=False),
            patch("crispy_haven.api._verify_demo_capability") as verify_capability,
        ):
            with self.assertRaises(frappe.ValidationError):
                submit_demo_payment_result(attempt.name, "other-attempt-capability")

        verify_capability.assert_not_called()

    def test_demo_callback_rejects_an_attempt_for_a_different_order(self):
        order = frappe._dict({"name": "SO-DEMO-RESULT"})
        attempt = frappe._dict({
            "name": "PA-DEMO-RESULT",
            "sales_order": "SO-OTHER",
            "payment_method": "E-Wallet",
            "is_simulated": 1,
            "status": "Pending",
        })
        with (
            patch("crispy_haven.api._require_demo_adapter_service"),
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api.frappe.db.get_value", return_value=order.name),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api.frappe.get_doc", return_value=attempt),
            patch("crispy_haven.api._verify_demo_capability") as verify_capability,
        ):
            with self.assertRaises(frappe.ValidationError):
                submit_demo_payment_result(
                    attempt.name,
                    "valid-capability",
                )

        verify_capability.assert_not_called()

    def test_resolved_attempt_rejects_a_conflicting_result(self):
        order = frappe._dict({"name": "SO-DEMO-RESULT"})
        attempt = frappe._dict({
            "name": "PA-DEMO-RESULT",
            "payment_method": "Card",
            "is_simulated": 1,
            "status": "Simulated",
            "demo_result_fingerprint": "previous-result",
        })
        with self.assertRaises(frappe.ValidationError):
            _resolve_demo_payment_attempt(
                order,
                attempt,
                "CARD_SIMULATED_SUCCESS",
                "cashier@example.test",
            )

    def test_demo_result_scenario_isolated_and_fail_closed(self):
        cases = (
            ("Card", "success", "CARD_SIMULATED_SUCCESS"),
            ("Card", "failure", "CARD_SIMULATED_FAILURE"),
            ("E-Wallet", "success", "SUCCESS"),
            ("E-Wallet", "failure", "FAILURE"),
        )
        for payment_method, scenario, expected in cases:
            with (
                self.subTest(payment_method=payment_method, scenario=scenario),
                patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
                patch.object(
                    frappe,
                    "conf",
                    frappe._dict({"crispy_haven_demo_payment_scenario": scenario}),
                ),
            ):
                self.assertEqual(
                    _configured_demo_payment_result(payment_method),
                    expected,
                )

        with (
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch.object(frappe, "conf", frappe._dict({})),
        ):
            with self.assertRaises(frappe.ValidationError):
                _configured_demo_payment_result("Card")

    def test_demo_account_must_be_the_approved_company_bank_clearing_leaf(self):
        account_link = "Card Clearing - CH"
        account = frappe._dict({
            "account_name": "Card Clearing",
            "company": "Crispy Haven - CH",
            "account_type": "Bank",
            "is_group": 0,
            "parent_account": "Bank Accounts - CH",
        })
        with (
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._get_payment_account", return_value=account_link),
            patch(
                "crispy_haven.api.frappe.db.get_value",
                side_effect=["CH", account, "Bank"],
            ),
        ):
            self.assertEqual(_get_demo_payment_account("Card"), account_link)

        with (
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._get_payment_account", return_value="Other Clearing - CH"),
            patch(
                "crispy_haven.api.frappe.db.get_value",
                side_effect=["CH", account, "Bank"],
            ),
        ):
            with self.assertRaises(frappe.ValidationError):
                _get_demo_payment_account("Card")

        account.account_type = "Cash"
        with (
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._get_payment_account", return_value=account_link),
            patch(
                "crispy_haven.api.frappe.db.get_value",
                side_effect=["CH", account, "Bank"],
            ),
        ):
            with self.assertRaises(frappe.ValidationError):
                _get_demo_payment_account("Card")

    def test_simulated_failure_does_not_create_payment_entry_or_release_order(self):
        order = frappe._dict({
            "name": "SO-DEMO-FAILURE",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "db_set": Mock(),
        })
        attempt = frappe._dict({
            "name": "PA-DEMO-FAILURE",
            "sales_order": order.name,
            "payment_method": "Card",
            "status": "Pending",
            "is_simulated": 1,
            "amount": 100,
            "currency": "PHP",
            "cash_tendered": 0,
            "change_due": 0,
            "payment_entry": None,
            "save": Mock(),
        })
        with (
            patch("crispy_haven.api._demo_attempt_expired", return_value=False),
            patch("crispy_haven.api._is_expired", return_value=False),
            patch("crispy_haven.api._record_event") as record_event,
            patch("crispy_haven.api._submit_payment_entry_operation") as submit_entry,
        ):
            result = _resolve_demo_payment_attempt(
                order,
                attempt,
                "CARD_SIMULATED_FAILURE",
                "cashier@example.test",
            )

        self.assertEqual(result["payment_status"], "Failed")
        self.assertTrue(result["simulated"])
        self.assertFalse(result["financial_settlement"])
        self.assertEqual(attempt.failure_reason, "SIMULATED_DEMO_FAILURE")
        order.db_set.assert_not_called()
        submit_entry.assert_not_called()
        record_event.assert_called_once()

    def test_successful_demo_payment_entry_is_marked_and_allocated_as_an_advance(self):
        order = frappe._dict({
            "name": "SO-DEMO-SUCCESS",
            "customer": "Walk-in Kiosk Customer",
            "company": "Crispy Haven - CH",
            "db_set": Mock(),
        })
        attempt = frappe._dict({
            "name": "PA-DEMO-SUCCESS",
            "sales_order": order.name,
            "payment_method": "Card",
            "status": "Pending",
            "is_simulated": 1,
            "amount": 100,
            "currency": "PHP",
            "cash_tendered": 0,
            "change_due": 0,
            "payment_entry": None,
            "accounting_operation_id": "demo-operation",
            "accounting_retry_count": 0,
            "demo_result": "CARD_SIMULATED_SUCCESS",
            "demo_result_fingerprint": "demo-result-fingerprint",
            "save": Mock(),
        })
        entry = frappe._dict({
            "name": "PE-DEMO-SUCCESS",
            "docstatus": 1,
            "payment_type": "Receive",
            "party_type": "Customer",
            "party": order.customer,
            "company": order.company,
            "paid_to": "Card Clearing - CH",
            "mode_of_payment": None,
            "custom_ch_payment_attempt": None,
            "custom_ch_payment_operation_key": None,
            "custom_ch_demo_payment": 0,
            "insert": Mock(),
            "submit": Mock(),
            "reload": Mock(),
        })
        with (
            patch("crispy_haven.api._is_isolated_demo_environment", return_value=True),
            patch("crispy_haven.api._find_payment_entry_for_operation", return_value=None),
            patch("crispy_haven.api.get_payment_entry", return_value=entry) as get_payment_entry,
            patch(
                "crispy_haven.api._payment_entry_sales_order_allocation",
                return_value=100,
            ),
            patch("crispy_haven.api._record_event") as record_event,
        ):
            result = _submit_payment_entry_operation(
                attempt,
                order,
                "Card",
                account="Card Clearing - CH",
                reference_no=None,
                actor_user="cashier@example.test",
                simulated=True,
            )

        get_payment_entry.assert_called_once_with(
            "Sales Order",
            order.name,
            party_amount=100,
            party_type="Customer",
            payment_type="Receive",
            bank_account="Card Clearing - CH",
        )
        self.assertEqual(entry.reference_no, f"SIMULATED-{attempt.name}")
        self.assertEqual(entry.remarks, SIMULATION_LABEL)
        self.assertEqual(entry.custom_ch_demo_payment, 1)
        self.assertEqual(entry.custom_ch_payment_attempt, attempt.name)
        self.assertEqual(entry.custom_ch_payment_operation_key, "demo-operation:0")
        self.assertEqual(attempt.status, "Simulated")
        self.assertEqual(attempt.payment_entry, entry.name)
        self.assertTrue(result["simulated"])
        self.assertFalse(result["financial_settlement"])
        self.assertEqual(order.db_set.call_args.args[0]["custom_ch_demo_payment"], 1)
        record_event.assert_called_once()

    def test_legacy_maya_qr_payment_cannot_bypass_attempt_flow(self):
        order = frappe._dict({
            "name": "SO-DEMO-002",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "grand_total": 10,
            "currency": "PHP",
            "precision": Mock(return_value=2),
        })
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._is_expired", return_value=False),
            patch("crispy_haven.api._expire_pending_demo_attempts"),
            patch("crispy_haven.api._has_active_demo_payment_attempt", return_value=False),
            patch("crispy_haven.api.frappe.db.get_value", return_value=None),
            patch(
                "crispy_haven.api.frappe.throw",
                side_effect=frappe.ValidationError("attempt flow required"),
            ) as throw,
            patch("crispy_haven.api._make_payment_attempt") as make_attempt,
        ):
            with self.assertRaises(frappe.ValidationError):
                record_payment(
                    sales_order=order.name,
                    payment_method="Maya QR",
                    idempotency_key="demo-payment-legacy-001",
                    actor_user="cashier@example.test",
                )

        self.assertEqual(
            throw.call_args.args[0],
            "Maya QR must use the isolated payment-attempt demonstration flow.",
        )
        make_attempt.assert_not_called()

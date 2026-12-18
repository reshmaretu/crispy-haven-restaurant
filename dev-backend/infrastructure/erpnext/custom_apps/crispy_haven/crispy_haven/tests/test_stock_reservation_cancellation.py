from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.api import (
    _cancel_active_order_stock_reservations,
    _cancel_order_stock_reservations,
    _expire_order,
    expire_unpaid_orders,
    modify_order,
    reject_order,
    void_order,
)


class TestStockReservationCancellation(TestCase):
    def tearDown(self):
        frappe.db.rollback()

    def make_order(self, **overrides):
        values = {
            "name": "SO-STOCK-RESERVATION-TEST",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "custom_ch_stock_entry": None,
            "custom_ch_sales_invoice": None,
            "custom_ch_demo_payment": 0,
            "grand_total": 100,
            "currency": "PHP",
            "delivery_date": "2026-12-18",
            "flags": frappe._dict({"ignore_permissions": False}),
            "db_set": Mock(),
            "cancel": Mock(),
            "update_reserved_qty": Mock(),
            "precision": lambda _field: 2,
            "items": [],
        }
        values.update(overrides)
        return SimpleNamespace(**values)

    def test_cashier_and_kitchen_cannot_directly_mutate_stock_reservations(self):
        for role in ("Cashier", "Kitchen Staff"):
            self.assertTrue(frappe.db.exists("Role", role), f"Missing expected role: {role}")
            user = frappe.get_doc(
                {
                    "doctype": "User",
                    "email": f"sre-permission-{role.lower().replace(' ', '-')}-test@example.test",
                    "first_name": f"SRE {role} Permission Test",
                    "enabled": 1,
                    "user_type": "Website User",
                    "send_welcome_email": 0,
                    "roles": [{"role": role}],
                }
            )
            user.insert(ignore_permissions=True)

            for permission in ("write", "create", "submit", "cancel", "delete"):
                with self.subTest(role=role, permission=permission):
                    self.assertFalse(
                        frappe.has_permission(
                            "Stock Reservation Entry",
                            ptype=permission,
                            user=user.name,
                        ),
                        f"{role} unexpectedly has direct SRE {permission} permission",
                    )

    def test_internal_helper_scopes_permission_bypass_to_reservation_and_restores_flags(self):
        observed = []
        reservation = frappe._dict(
            {
                "name": "SRE-HELPER-TEST",
                "flags": frappe._dict({"ignore_permissions": False}),
                "cancel": Mock(
                    side_effect=lambda: observed.append(
                        ("reservation", reservation.flags.ignore_permissions)
                    )
                ),
            }
        )
        order = self.make_order(
            update_reserved_qty=Mock(
                side_effect=lambda: observed.append(
                    ("order", order.flags.ignore_permissions)
                )
            )
        )

        with patch("crispy_haven.api.frappe.get_doc", return_value=reservation):
            _cancel_order_stock_reservations(
                order,
                [frappe._dict({"name": reservation.name})],
            )

        self.assertEqual(observed, [("reservation", True), ("order", True)])
        self.assertFalse(reservation.flags.ignore_permissions)
        self.assertFalse(order.flags.ignore_permissions)
        reservation.cancel.assert_called_once_with()
        order.update_reserved_qty.assert_called_once_with()

    def test_failed_reservation_cancel_restores_permission_flags_and_stops_order_update(self):
        reservation = frappe._dict(
            {
                "name": "SRE-FAIL-TEST",
                "flags": frappe._dict({"ignore_permissions": False}),
                "cancel": Mock(side_effect=RuntimeError("injected SRE cancellation failure")),
            }
        )
        order = self.make_order()

        with patch("crispy_haven.api.frappe.get_doc", return_value=reservation):
            with self.assertRaisesRegex(RuntimeError, "injected SRE cancellation failure"):
                _cancel_order_stock_reservations(
                    order,
                    [frappe._dict({"name": reservation.name})],
                )

        self.assertFalse(reservation.flags.ignore_permissions)
        self.assertFalse(order.flags.ignore_permissions)
        order.update_reserved_qty.assert_not_called()

    def test_active_reservation_helper_is_order_scoped_and_idempotent(self):
        order = self.make_order()
        active_rows = [frappe._dict({"name": "SRE-ACTIVE-TEST"})]

        with (
            patch("crispy_haven.api.frappe.get_all", side_effect=[active_rows, []]) as get_all,
            patch("crispy_haven.api._cancel_order_stock_reservations") as cancel_rows,
        ):
            self.assertEqual(_cancel_active_order_stock_reservations(order), 1)
            self.assertEqual(_cancel_active_order_stock_reservations(order), 0)

        self.assertEqual(get_all.call_count, 2)
        self.assertEqual(
            get_all.call_args_list[0].kwargs["filters"],
            {
                "voucher_type": "Sales Order",
                "voucher_no": order.name,
                "docstatus": 1,
            },
        )
        cancel_rows.assert_called_once_with(order, active_rows)

    def test_expiry_releases_reservations_before_status_and_sales_order_cancel(self):
        events = []
        order = self.make_order(
            db_set=Mock(side_effect=lambda *_args, **_kwargs: events.append("status")),
            cancel=Mock(side_effect=lambda: events.append("cancel")),
        )

        with (
            patch("crispy_haven.api._expire_pending_demo_attempts"),
            patch("crispy_haven.api._has_unresolved_payment_attempt", return_value=False),
            patch(
                "crispy_haven.api._cancel_active_order_stock_reservations",
                side_effect=lambda _order: events.append("release"),
            ),
            patch("crispy_haven.api._record_event"),
        ):
            _expire_order(order)

        self.assertEqual(events, ["release", "status", "cancel"])

    def test_failed_expiry_release_does_not_mutate_or_cancel_the_order(self):
        order = self.make_order()

        with (
            patch("crispy_haven.api._expire_pending_demo_attempts"),
            patch("crispy_haven.api._has_unresolved_payment_attempt", return_value=False),
            patch(
                "crispy_haven.api._cancel_active_order_stock_reservations",
                side_effect=RuntimeError("injected reservation failure"),
            ),
            patch("crispy_haven.api._record_event") as record_event,
        ):
            with self.assertRaisesRegex(RuntimeError, "injected reservation failure"):
                _expire_order(order)

        order.db_set.assert_not_called()
        order.cancel.assert_not_called()
        record_event.assert_not_called()

    def test_cashier_void_uses_internal_reservation_helper_before_order_cancel(self):
        events = []
        order = self.make_order(
            db_set=Mock(side_effect=lambda *_args, **_kwargs: events.append("status")),
            cancel=Mock(side_effect=lambda: events.append("cancel")),
        )
        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("customer request", "key-hash", "payload-hash"),
            ),
            patch("crispy_haven.api._find_order_transition_replay", return_value=None),
            patch("crispy_haven.api._assert_cancellation_has_no_submitted_advance"),
            patch(
                "crispy_haven.api._cancel_active_order_stock_reservations",
                side_effect=lambda _order: events.append("release"),
            ),
            patch(
                "crispy_haven.api._record_event",
                return_value={"occurred_at_utc": "2026-12-18T00:00:00Z"},
            ),
        ):
            result = void_order(
                order.name,
                "customer request",
                "void-stock-test-001",
                "cashier@example.test",
            )

        self.assertEqual(result["status"], "Voided")
        self.assertEqual(events, ["release", "status", "cancel"])

    def test_kitchen_rejection_without_advance_uses_internal_helper(self):
        events = []
        order = self.make_order(
            custom_ch_restaurant_status="Awaiting Kitchen",
            db_set=Mock(side_effect=lambda *_args, **_kwargs: events.append("status")),
            cancel=Mock(side_effect=lambda: events.append("cancel")),
        )
        with (
            patch("crispy_haven.api._require_actor", return_value="kitchen@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("out of stock", "key-hash", "payload-hash"),
            ),
            patch("crispy_haven.api._find_order_transition_replay", return_value=None),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=0),
            patch(
                "crispy_haven.api._cancel_active_order_stock_reservations",
                side_effect=lambda _order: events.append("release"),
            ),
            patch(
                "crispy_haven.api._record_event",
                return_value={"occurred_at_utc": "2026-12-18T00:00:00Z"},
            ),
        ):
            result = reject_order(
                order.name,
                "out of stock",
                "reject-stock-test-001",
                "kitchen@example.test",
            )

        self.assertEqual(result["status"], "Rejected")
        self.assertEqual(events, ["release", "status", "cancel"])

    def test_kitchen_rejection_with_advance_keeps_existing_reservation_reconciliation(self):
        order = self.make_order(custom_ch_restaurant_status="Awaiting Kitchen")
        reservation_rows = [frappe._dict({"name": "SRE-ADVANCE-TEST"})]

        with (
            patch("crispy_haven.api._require_actor", return_value="kitchen@example.test"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("manager review", "key-hash", "payload-hash"),
            ),
            patch("crispy_haven.api._find_order_transition_replay", return_value=None),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=100),
            patch("crispy_haven.api.frappe.get_all", return_value=reservation_rows),
            patch("crispy_haven.api._cancel_order_stock_reservations") as cancel_rows,
            patch("crispy_haven.api._refresh_order_reserved_quantities") as refresh_bins,
            patch("crispy_haven.api._cancel_active_order_stock_reservations") as generic_cancel,
            patch(
                "crispy_haven.api._record_event",
                return_value={"occurred_at_utc": "2026-12-18T00:00:00Z"},
            ),
        ):
            result = reject_order(
                order.name,
                "manager review",
                "reject-advance-test-001",
                "kitchen@example.test",
            )

        self.assertEqual(result["status"], "Rejected")
        cancel_rows.assert_called_once_with(order, reservation_rows)
        refresh_bins.assert_called_once()
        generic_cancel.assert_not_called()
        order.cancel.assert_not_called()

    def test_order_modification_releases_old_reservations_before_replacing_items(self):
        events = []
        old_item = SimpleNamespace(
            item_code="OLD-ITEM",
            qty=1,
            warehouse="Main-Kitchen CH",
            reserve_stock=1,
            is_stock_item=1,
            name="SOI-OLD",
            stock_qty=1,
        )
        order = self.make_order(
            items=[old_item],
            set=Mock(side_effect=lambda field, value: (events.append("replace-items"), setattr(order, field, value))),
            append=Mock(
                side_effect=lambda field, value: order.items.append(
                    SimpleNamespace(
                        **value,
                        name="SOI-NEW",
                        is_stock_item=1,
                        stock_qty=1,
                    )
                )
            ),
            set_missing_values=Mock(),
            calculate_taxes_and_totals=Mock(),
            save=Mock(),
            _create_stock_reservation_entries=Mock(),
            cancel_stock_reservation_entries=Mock(),
            reload=Mock(),
        )

        with (
            patch("crispy_haven.api._require_actor", return_value="cashier@example.test"),
            patch("crispy_haven.api._validate_requested_items", return_value={"NEW-ITEM": True}),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=0),
            patch("crispy_haven.api.frappe.get_all", return_value=[]),
            patch(
                "crispy_haven.api._cancel_active_order_stock_reservations",
                side_effect=lambda _order: events.append("release"),
            ),
            patch("crispy_haven.api._refresh_order_reserved_quantities"),
            patch("crispy_haven.api._assert_full_reservation"),
            patch("crispy_haven.api._replace_uncompleted_checklists"),
            patch("crispy_haven.api._record_event"),
            patch("crispy_haven.api._serialize_order", return_value={"id": order.name}),
        ):
            result = modify_order(
                order.name,
                [{"item_code": "NEW-ITEM", "qty": 1}],
                "cashier@example.test",
            )

        self.assertEqual(result["id"], order.name)
        self.assertEqual(events, ["release", "replace-items"])
        order.cancel_stock_reservation_entries.assert_not_called()
        order.save.assert_called_once_with(ignore_permissions=True)
        order._create_stock_reservation_entries.assert_called_once_with(notify=False)

    def test_scheduler_expiry_rolls_back_failed_candidate_before_logging(self):
        candidate = frappe._dict({"name": "SO-EXPIRY-ROLLBACK-TEST"})
        order = frappe._dict(
            {
                "name": candidate.name,
                "docstatus": 1,
                "custom_ch_restaurant_status": "Awaiting Payment",
            }
        )
        sequence = Mock()
        with (
            patch("crispy_haven.api.frappe.get_all", return_value=[candidate]),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._has_unresolved_payment_attempt", return_value=False),
            patch("crispy_haven.api._is_expired", return_value=True),
            patch(
                "crispy_haven.api._expire_order",
                side_effect=RuntimeError("injected scheduler expiry failure"),
            ),
            patch("crispy_haven.api.frappe.db.savepoint") as savepoint,
            patch("crispy_haven.api.frappe.db.rollback") as rollback,
            patch("crispy_haven.api.frappe.get_traceback", return_value="safe traceback"),
            patch("crispy_haven.api.frappe.log_error") as log_error,
        ):
            sequence.attach_mock(savepoint, "savepoint")
            sequence.attach_mock(rollback, "rollback")
            sequence.attach_mock(log_error, "log_error")
            with self.assertRaisesRegex(RuntimeError, "injected scheduler expiry failure"):
                expire_unpaid_orders()

        savepoint_name = savepoint.call_args.args[0]
        self.assertTrue(savepoint_name.startswith("ch_expiry_"))
        rollback.assert_called_once_with(save_point=savepoint_name)
        self.assertEqual(
            [call[0] for call in sequence.mock_calls],
            ["savepoint", "rollback", "log_error"],
        )

    def test_scheduler_uses_utc_expiry_filter_and_skips_paid_orders(self):
        candidate = frappe._dict({"name": "SO-PAID-EXPIRY-TEST"})
        paid_order = SimpleNamespace(
            name=candidate.name,
            docstatus=1,
            custom_ch_restaurant_status="Paid",
        )
        with (
            patch("crispy_haven.api.frappe.get_all", return_value=[candidate]) as get_all,
            patch("crispy_haven.api._lock_sales_order", return_value=paid_order),
            patch("crispy_haven.api._has_unresolved_payment_attempt") as unresolved,
            patch("crispy_haven.api._expire_order") as expire,
        ):
            expire_unpaid_orders()

        filters = get_all.call_args.kwargs["filters"]
        self.assertEqual(filters["docstatus"], 1)
        self.assertEqual(filters["custom_ch_restaurant_status"], "Awaiting Payment")
        self.assertEqual(filters["custom_ch_expires_at_utc"][0], "<=")
        self.assertIn("T", filters["custom_ch_expires_at_utc"][1])
        self.assertTrue(filters["custom_ch_expires_at_utc"][1].endswith("Z"))
        unresolved.assert_not_called()
        expire.assert_not_called()

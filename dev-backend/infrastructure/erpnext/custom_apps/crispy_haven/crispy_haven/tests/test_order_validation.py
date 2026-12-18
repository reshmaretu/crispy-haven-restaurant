from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.api import (
    _apply_senior_pwd_discount,
    get_order_by_client_reference,
    _invoice_has_reconciled_advance,
    _is_expired,
    _order_request_matches,
    _prepare_sales_invoice,
    _refresh_order_reserved_quantities,
    _serialize_checklist,
    _serialize_order,
    _to_utc_naive,
    get_checklists,
)
from crispy_haven import api
from crispy_haven.order_validation import (
    CHECKLIST_INCOMPLETE_MESSAGE,
    validate_kitchen_stock_entry,
    validate_restaurant_order,
)


class DocumentFixture(SimpleNamespace):
    def __init__(self, values=None, **kwargs):
        super().__init__(**(values or {}), **kwargs)

    def get(self, key, default=None):
        return getattr(self, key, default)


class TestSalesOrderReservedQuantityRefresh(TestCase):
    @patch("erpnext.stock.stock_balance.update_bin_qty")
    @patch("erpnext.stock.stock_balance.get_reserved_qty", return_value=3)
    def test_removed_stock_item_bin_is_recalculated(self, get_reserved_qty, update_bin_qty):
        order = SimpleNamespace(
            items=[
                frappe._dict(
                    {
                        "item_code": "CURRENT",
                        "warehouse": "Main-Kitchen CH",
                        "is_stock_item": 1,
                    }
                )
            ],
            update_reserved_qty=Mock(),
        )

        _refresh_order_reserved_quantities(
            order,
            {
                ("CURRENT", "Main-Kitchen CH"),
                ("REMOVED", "Main-Kitchen CH"),
            },
        )

        order.update_reserved_qty.assert_called_once_with()
        get_reserved_qty.assert_called_once_with("REMOVED", "Main-Kitchen CH")
        update_bin_qty.assert_called_once_with(
            "REMOVED",
            "Main-Kitchen CH",
            {"reserved_qty": 3},
        )


class TestClientReferenceOrderLookup(TestCase):
    def test_sales_order_table_number_custom_field_is_installed(self):
        self.assertTrue(frappe.get_meta("Sales Order").has_field("custom_ch_table_number"))

    def test_client_reference_replay_requires_the_original_order_payload(self):
        order = frappe._dict({
            "custom_ch_order_type": "Take-out",
            "items": [
                frappe._dict({"item_code": "ITEM-1", "qty": 2}),
                frappe._dict({"item_code": "ITEM-2", "qty": 1}),
            ],
        })

        self.assertTrue(
            _order_request_matches(
                order,
                [
                    {"item_code": "ITEM-2", "qty": 1},
                    {"item_code": "ITEM-1", "qty": 2},
                ],
                "Take-out",
            )
        )
        self.assertFalse(
            _order_request_matches(
                order,
                [{"item_code": "ITEM-1", "qty": 1}],
                "Take-out",
            )
        )
        self.assertFalse(
            _order_request_matches(
                order,
                [
                    {"item_code": "ITEM-1", "qty": 2},
                    {"item_code": "ITEM-2", "qty": 1},
                ],
                "Dine-in",
            )
        )

    def test_client_reference_replay_includes_dine_in_table_number(self):
        order = frappe._dict(
            {
                "custom_ch_order_type": "Dine-in",
                "custom_ch_table_number": "T07",
                "items": [frappe._dict({"item_code": "ITEM-1", "qty": 1})],
            }
        )
        items = [{"item_code": "ITEM-1", "qty": 1}]
        self.assertTrue(_order_request_matches(order, items, "Dine-in", "T07"))
        self.assertFalse(_order_request_matches(order, items, "Dine-in", "T08"))
        self.assertFalse(_order_request_matches(order, items, "Dine-in", None))
        self.assertFalse(_order_request_matches(order, items, "Take-out", "T07"))

    @patch("crispy_haven.api.frappe.throw", side_effect=frappe.ValidationError)
    @patch("crispy_haven.api.frappe.has_permission")
    def test_create_order_rejects_table_label_without_t_prefix(self, _has_permission, _throw):
        with self.assertRaises(frappe.ValidationError):
            api.create_order(
                items=[{"item_code": "ITEM-1", "qty": 1}],
                order_type="Dine-in",
                client_reference="table-format-reference-123",
                table_number="A07",
            )

    def test_existing_order_is_returned_for_a_valid_client_reference(self):
        expected = {"id": "SAL-ORD-EXISTING"}
        order = object()

        with (
            patch.object(api.frappe, "has_permission") as has_permission,
            patch.object(
                api.frappe.db,
                "get_value",
                return_value="SAL-ORD-EXISTING",
            ) as get_value,
            patch.object(api.frappe, "get_doc", return_value=order) as get_doc,
            patch.object(api, "_serialize_order", return_value=expected) as serialize_order,
        ):
            result = get_order_by_client_reference("retry-reference-123")

        self.assertEqual(result, {"order": expected})
        has_permission.assert_called_once_with("Sales Order", ptype="read", throw=True)
        get_value.assert_called_once_with(
            "Sales Order",
            {"custom_ch_client_ref": "retry-reference-123"},
            "name",
        )
        get_doc.assert_called_once_with("Sales Order", "SAL-ORD-EXISTING")
        serialize_order.assert_called_once_with(order)

    def test_missing_order_returns_none(self):
        with (
            patch.object(api.frappe, "has_permission"),
            patch.object(api.frappe.db, "get_value", return_value=None),
        ):
            self.assertEqual(
                get_order_by_client_reference("retry-reference-123"),
                {"order": None},
            )

    def test_invalid_client_reference_is_rejected(self):
        with (
            patch.object(api.frappe, "has_permission"),
            patch.object(api.frappe.db, "get_value") as get_value,
            patch.object(api.frappe, "throw", side_effect=frappe.ValidationError),
        ):
            with self.assertRaises(frappe.ValidationError):
                get_order_by_client_reference("invalid/ref")

        self.assertFalse(
            any(
                call.args[:3]
                == (
                    "Sales Order",
                    {"custom_ch_client_ref": "invalid/ref"},
                    "name",
                )
                for call in get_value.call_args_list
            )
        )


class TestRestaurantOrderValidation(TestCase):
    def make_order(self, item_names):
        order = frappe._dict(
            {
                "name": "SO-TEST",
                "custom_ch_restaurant_status": "Ready",
                "items": [
                    frappe._dict({"name": name, "item_code": name, "item_name": name})
                    for name in item_names
                ],
            }
        )
        order.get_doc_before_save = lambda: None
        order.flags = frappe._dict()
        return order

    @patch("crispy_haven.order_validation.frappe.get_all")
    def test_ready_requires_a_checklist_for_every_order_item(self, get_all):
        get_all.return_value = [
            frappe._dict({"sales_order_item": "SOI-1", "is_complete": 1}),
        ]

        with self.assertRaisesRegex(frappe.ValidationError, CHECKLIST_INCOMPLETE_MESSAGE):
            validate_restaurant_order(self.make_order(["SOI-1", "SOI-2"]))

    @patch("crispy_haven.order_validation.frappe.get_all")
    def test_ready_requires_every_required_checklist_task_to_be_complete(self, get_all):
        get_all.return_value = [
            frappe._dict({"sales_order_item": "SOI-1", "is_complete": 1}),
            frappe._dict({"sales_order_item": "SOI-1", "is_complete": 0}),
        ]

        with self.assertRaises(frappe.ValidationError):
            validate_restaurant_order(self.make_order(["SOI-1"]))

    @patch("crispy_haven.order_validation.frappe.get_all")
    def test_ready_is_allowed_when_all_order_item_tasks_are_complete(self, get_all):
        get_all.return_value = [
            frappe._dict({"sales_order_item": "SOI-1", "is_complete": 1}),
            frappe._dict({"sales_order_item": "SOI-2", "is_complete": 1}),
        ]

        validate_restaurant_order(self.make_order(["SOI-1", "SOI-2"]))

    @patch("crispy_haven.order_validation.frappe.get_all")
    def test_non_ready_orders_do_not_query_checklists(self, get_all):
        order = self.make_order(["SOI-1"])
        order.custom_ch_restaurant_status = "Preparing"

        validate_restaurant_order(order)

        get_all.assert_not_called()

    @patch("crispy_haven.order_validation.frappe.db.exists")
    @patch("crispy_haven.order_validation.frappe.get_doc")
    def test_duplicate_submitted_kitchen_issue_is_rejected(self, get_doc, exists):
        get_doc.return_value = frappe._dict(
            {
                "docstatus": 1,
                "custom_ch_restaurant_status": "Awaiting Kitchen",
            }
        )
        exists.return_value = "MAT-ISS-EXISTING"
        issue = frappe._dict(
            {
                "name": "MAT-ISS-NEW",
                "purpose": "Material Issue",
                "custom_ch_sales_order": "SO-TEST",
            }
        )

        with self.assertRaises(frappe.ValidationError):
            validate_kitchen_stock_entry(issue)

        exists.assert_called_once()


class TestUtcExpiry(TestCase):
    def test_expiry_uses_utc_and_expires_at_the_exact_boundary(self):
        expiry = datetime(2026, 12, 2, 10, 10, tzinfo=timezone.utc)
        order = frappe._dict(
            {"custom_ch_expires_at_utc": expiry.isoformat().replace("+00:00", "Z")}
        )

        self.assertFalse(_is_expired(order, now=expiry - timedelta(microseconds=1)))
        self.assertTrue(_is_expired(order, now=expiry))
        self.assertTrue(_is_expired(order, now=expiry + timedelta(microseconds=1)))

    def test_datetime_field_value_is_naive_utc(self):
        input_value = datetime(
            2026,
            12,
            2,
            18,
            36,
            tzinfo=timezone(timedelta(hours=8)),
        )

        self.assertEqual(_to_utc_naive(input_value), datetime(2026, 12, 2, 10, 36))

    def test_naive_datetime_is_already_utc(self):
        input_value = datetime(2026, 12, 2, 10, 36)

        self.assertEqual(_to_utc_naive(input_value), input_value)


class TestUtcSerialization(TestCase):
    def test_order_timestamps_are_explicit_utc_instants(self):
        order = SimpleNamespace(
            **{
                "name": "SO-UTC-TEST",
                "custom_ch_client_ref": "utc-test",
                "custom_ch_order_type": "Take-out",
                "custom_ch_restaurant_status": "Preparing",
                "docstatus": 1,
                "creation": datetime(2026, 12, 2, 10, 36),
                "custom_ch_expires_at_utc": "2026-12-02T10:46:00Z",
                "items": [],
                "grand_total": 100,
                "currency": "PHP",
                "custom_ch_payment_attempt": None,
                "custom_ch_stock_entry": None,
                "custom_ch_sales_invoice": None,
                "custom_ch_kitchen_accepted_at": datetime(
                    2026,
                    12,
                    2,
                    18,
                    36,
                    tzinfo=timezone(timedelta(hours=8)),
                ),
                "custom_ch_kitchen_accepted_by": "kitchen@example.local",
                "custom_ch_kitchen_rejected_at": None,
                "custom_ch_kitchen_rejected_by": None,
                "custom_ch_kitchen_rejection_reason": None,
                "custom_ch_demo_payment": 0,
            }
        )
        order.get = lambda key, default=None: getattr(order, key, default)

        serialized = _serialize_order(order)

        self.assertEqual(serialized["created_at"], "2026-12-02T10:36:00Z")
        self.assertEqual(serialized["accepted_at"], "2026-12-02T10:36:00Z")
        self.assertIsNone(serialized["rejected_at"])

    @patch("crispy_haven.api.frappe.db.get_value")
    def test_checklist_timestamp_is_explicit_utc(self, get_value):
        get_value.return_value = frappe._dict(
            {
                "item_code": "ITEM-UTC-TEST",
                "item_name": "Test item",
                "parent": "SO-UTC-TEST",
                "parenttype": "Sales Order",
            }
        )
        task = frappe._dict(
            {
                "name": "KCI-UTC-TEST",
                "sales_order": "SO-UTC-TEST",
                "sales_order_item": "SOI-UTC-TEST",
                "task_label": "Preparation complete",
                "is_required": 1,
                "is_complete": 1,
                "completed_by": "kitchen@example.local",
                "completed_at": datetime(2026, 12, 2, 18, 36, tzinfo=timezone(timedelta(hours=8))),
            }
        )

        self.assertEqual(
            _serialize_checklist(task)["completed_at"],
            "2026-12-02T10:36:00Z",
        )

    @patch("crispy_haven.api.frappe.db.get_value")
    @patch("crispy_haven.api._require_actor")
    @patch("crispy_haven.api.frappe.get_doc")
    @patch("crispy_haven.api.frappe.get_all")
    def test_checklist_list_normalizes_completed_timestamp(
        self, get_all, get_doc, _require_actor, get_value
    ):
        get_doc.return_value = DocumentFixture(
            {
                "name": "SO-UTC-TEST",
                "set_warehouse": api.WAREHOUSE,
                "docstatus": 1,
                "custom_ch_restaurant_status": "Preparing",
                "items": [frappe._dict({"name": "SOI-UTC-TEST"})],
            }
        )
        get_value.return_value = frappe._dict(
            {
                "item_code": "ITEM-TEST",
                "item_name": "Test item",
                "parent": "SO-UTC-TEST",
                "parenttype": "Sales Order",
            }
        )
        get_all.return_value = [
            frappe._dict(
                {
                    "name": "KCI-UTC-TEST",
                    "sales_order": "SO-UTC-TEST",
                    "sales_order_item": "SOI-UTC-TEST",
                    "task_label": "Preparation complete",
                    "is_required": 1,
                    "is_complete": 1,
                    "completed_by": "kitchen@example.local",
                    "completed_at": datetime(2026, 12, 2, 10, 36),
                    "idx": 2,
                }
            )
        ]

        result = get_checklists("SO-UTC-TEST", "kitchen@example.local")

        self.assertEqual(result[0]["completed_at"], "2026-12-02T10:36:00Z")
        self.assertEqual(result[0]["item_code"], "ITEM-TEST")
        self.assertEqual(result[0]["item_name"], "Test item")
        self.assertEqual(result[0]["position"], 2)
        self.assertIn("sales_order", get_all.call_args[1]["fields"])


class TestKitchenChecklistUpdate(TestCase):
    @patch("crispy_haven.api._record_event")
    @patch("crispy_haven.api.frappe.get_doc")
    @patch("crispy_haven.api._lock_sales_order")
    @patch("crispy_haven.api._require_actor")
    def test_checklist_cannot_reference_an_item_from_another_order(
        self, _require_actor, lock_order, get_doc, record_event
    ):
        order = DocumentFixture(
            {
                "name": "SO-TEST",
                "set_warehouse": api.WAREHOUSE,
                "docstatus": 1,
                "custom_ch_restaurant_status": "Preparing",
                "items": [frappe._dict({"name": "SOI-TEST"})],
            }
        )
        task = frappe._dict(
            {
                "name": "KCI-TEST",
                "sales_order": "SO-TEST",
                "sales_order_item": "SOI-OTHER",
                "is_complete": 0,
            }
        )
        task.save = Mock()
        lock_order.return_value = order
        get_doc.return_value = task

        with self.assertRaises(frappe.DoesNotExistError):
            api.update_checklist("SO-TEST", "KCI-TEST", True, "kitchen@example.local")

        task.save.assert_not_called()
        record_event.assert_not_called()

    @patch("crispy_haven.api._serialize_checklist", return_value={"id": "KCI-TEST"})
    @patch("crispy_haven.api._record_event")
    @patch("crispy_haven.api.frappe.get_doc")
    @patch("crispy_haven.api._lock_sales_order")
    @patch("crispy_haven.api._require_actor")
    def test_repeated_checklist_value_has_no_save_or_duplicate_audit(
        self, _require_actor, lock_order, get_doc, record_event, serialize_checklist
    ):
        order = DocumentFixture(
            {
                "name": "SO-TEST",
                "set_warehouse": api.WAREHOUSE,
                "docstatus": 1,
                "custom_ch_restaurant_status": "Preparing",
                "items": [frappe._dict({"name": "SOI-TEST"})],
            }
        )
        task = frappe._dict(
            {
                "name": "KCI-TEST",
                "sales_order": "SO-TEST",
                "sales_order_item": "SOI-TEST",
                "is_complete": 1,
            }
        )
        task.save = Mock()
        lock_order.return_value = order
        get_doc.return_value = task

        result = api.update_checklist("SO-TEST", "KCI-TEST", True, "kitchen@example.local")

        self.assertEqual(result, {"id": "KCI-TEST"})
        task.save.assert_not_called()
        record_event.assert_not_called()
        serialize_checklist.assert_called_once_with(task)

    @patch("crispy_haven.api._serialize_checklist", return_value={"id": "KCI-TEST"})
    @patch("crispy_haven.api._record_event")
    @patch("crispy_haven.api._utc_now_naive", return_value=datetime(2026, 12, 6, 2, 0))
    @patch("crispy_haven.api.frappe.get_doc")
    @patch("crispy_haven.api._lock_sales_order")
    @patch("crispy_haven.api._require_actor")
    def test_changed_checklist_value_is_saved_and_audited_with_item_linkage(
        self,
        _require_actor,
        lock_order,
        get_doc,
        _utc_now,
        record_event,
        _serialize_checklist,
    ):
        order = DocumentFixture(
            {
                "name": "SO-TEST",
                "set_warehouse": api.WAREHOUSE,
                "docstatus": 1,
                "custom_ch_restaurant_status": "Preparing",
                "items": [frappe._dict({"name": "SOI-TEST"})],
            }
        )
        task = frappe._dict(
            {
                "name": "KCI-TEST",
                "sales_order": "SO-TEST",
                "sales_order_item": "SOI-TEST",
                "is_complete": 0,
            }
        )
        task.save = Mock()
        lock_order.return_value = order
        get_doc.return_value = task

        api.update_checklist("SO-TEST", "KCI-TEST", 1, "kitchen@example.local")

        self.assertEqual(task.is_complete, 1)
        self.assertEqual(task.completed_by, "kitchen@example.local")
        self.assertEqual(task.completed_at, datetime(2026, 12, 6, 2, 0))
        task.save.assert_called_once_with(ignore_permissions=True)
        record_event.assert_called_once_with(
            order,
            "kitchen_checklist_updated",
            {
                "checklist_item": "KCI-TEST",
                "sales_order_item": "SOI-TEST",
                "was_complete": False,
                "is_complete": True,
            },
            "kitchen@example.local",
        )


class TestInvoiceAdvanceReconciliation(TestCase):
    def make_invoice(self, allocated_amount=20000):
        invoice = SimpleNamespace(
            docstatus=1,
            advances=[
                SimpleNamespace(
                    reference_type="Payment Entry",
                    reference_name="ACC-PAY-TEST",
                    allocated_amount=allocated_amount,
                )
            ],
            grand_total=20000,
            customer="Walk-in Kiosk Customer",
            company="Crispy Haven - CH",
            currency="PHP",
            precision=lambda _field: 2,
        )
        return invoice

    @patch("crispy_haven.api.frappe.db.exists")
    @patch("crispy_haven.api.frappe.db.get_value")
    def test_submitted_invoice_uses_allocated_payment_attempt_as_source(
        self,
        get_value,
        exists,
    ):
        get_value.side_effect = [
            frappe._dict(
                {
                    "custom_ch_payment_attempt": "PAY-ATTEMPT-TEST",
                    "custom_ch_demo_payment": 0,
                    "customer": "Walk-in Kiosk Customer",
                    "company": "Crispy Haven - CH",
                }
            ),
            frappe._dict(
                {
                    "sales_order": "SAL-ORD-TEST",
                    "payment_entry": "ACC-PAY-TEST",
                    "payment_method": "Cash",
                    "status": "Confirmed",
                    "is_simulated": 0,
                    "amount": 20000,
                    "currency": "PHP",
                    "accounting_operation_id": "operation-test",
                    "accounting_retry_count": 0,
                }
            ),
            frappe._dict(
                {
                    "docstatus": 1,
                    "payment_type": "Receive",
                    "party_type": "Customer",
                    "party": "Walk-in Kiosk Customer",
                    "company": "Crispy Haven - CH",
                    "mode_of_payment": "Cash",
                    "paid_to": "Cash - CH",
                    "custom_ch_payment_attempt": "PAY-ATTEMPT-TEST",
                    "custom_ch_payment_operation_key": "operation-test:0",
                    "custom_ch_demo_payment": 0,
                }
            ),
        ]

        self.assertTrue(_invoice_has_reconciled_advance(self.make_invoice(), "SAL-ORD-TEST"))
        exists.assert_not_called()

    @patch("crispy_haven.api.frappe.db.get_value")
    def test_partial_invoice_advance_is_not_reconciled(self, get_value):
        get_value.side_effect = [
            frappe._dict(
                {
                    "custom_ch_payment_attempt": "PAY-ATTEMPT-TEST",
                    "custom_ch_demo_payment": 0,
                    "customer": "Walk-in Kiosk Customer",
                    "company": "Crispy Haven - CH",
                }
            ),
            frappe._dict(
                {
                    "sales_order": "SAL-ORD-TEST",
                    "payment_entry": "ACC-PAY-TEST",
                    "payment_method": "Cash",
                    "status": "Confirmed",
                    "is_simulated": 0,
                    "amount": 20000,
                    "currency": "PHP",
                    "accounting_operation_id": "operation-test",
                    "accounting_retry_count": 0,
                }
            ),
            frappe._dict(
                {
                    "docstatus": 1,
                    "payment_type": "Receive",
                    "party_type": "Customer",
                    "party": "Walk-in Kiosk Customer",
                    "company": "Crispy Haven - CH",
                    "mode_of_payment": "Cash",
                    "paid_to": "Cash - CH",
                    "custom_ch_payment_attempt": "PAY-ATTEMPT-TEST",
                    "custom_ch_payment_operation_key": "operation-test:0",
                    "custom_ch_demo_payment": 0,
                }
            ),
        ]

        self.assertFalse(
            _invoice_has_reconciled_advance(self.make_invoice(19999), "SAL-ORD-TEST")
        )

    @patch("crispy_haven.api.frappe.db.get_value")
    def test_simulated_payment_cannot_reconcile_a_non_demo_invoice(self, get_value):
        get_value.side_effect = [
            frappe._dict(
                {
                    "custom_ch_payment_attempt": "PAY-ATTEMPT-TEST",
                    "custom_ch_demo_payment": 0,
                    "customer": "Walk-in Kiosk Customer",
                    "company": "Crispy Haven - CH",
                }
            ),
            frappe._dict(
                {
                    "sales_order": "SAL-ORD-TEST",
                    "payment_entry": "ACC-PAY-TEST",
                    "status": "Simulated",
                    "is_simulated": 1,
                    "amount": 20000,
                    "currency": "PHP",
                }
            ),
        ]

        self.assertFalse(_invoice_has_reconciled_advance(self.make_invoice(), "SAL-ORD-TEST"))

    @patch("crispy_haven.api._is_isolated_demo_environment", return_value=True)
    @patch("crispy_haven.api._get_demo_payment_account", return_value="Card Clearing - CH")
    @patch("crispy_haven.api.frappe.db.get_value")
    def test_simulated_advance_reconciles_only_with_demo_markers(
        self,
        get_value,
        _demo_account,
        _isolated,
    ):
        get_value.side_effect = [
            frappe._dict(
                {
                    "custom_ch_payment_attempt": "PAY-ATTEMPT-TEST",
                    "custom_ch_demo_payment": 1,
                    "customer": "Walk-in Kiosk Customer",
                    "company": "Crispy Haven - CH",
                }
            ),
            frappe._dict(
                {
                    "sales_order": "SAL-ORD-TEST",
                    "payment_entry": "ACC-PAY-TEST",
                    "payment_method": "Card",
                    "status": "Simulated",
                    "is_simulated": 1,
                    "amount": 20000,
                    "currency": "PHP",
                    "accounting_operation_id": "operation-test",
                    "accounting_retry_count": 0,
                }
            ),
            frappe._dict(
                {
                    "docstatus": 1,
                    "payment_type": "Receive",
                    "party_type": "Customer",
                    "party": "Walk-in Kiosk Customer",
                    "company": "Crispy Haven - CH",
                    "mode_of_payment": "Card",
                    "paid_to": "Card Clearing - CH",
                    "custom_ch_payment_attempt": "PAY-ATTEMPT-TEST",
                    "custom_ch_payment_operation_key": "operation-test:0",
                    "custom_ch_demo_payment": 1,
                }
            ),
        ]

        self.assertTrue(_invoice_has_reconciled_advance(self.make_invoice(), "SAL-ORD-TEST"))


class TestSalesInvoiceAdvancePreparation(TestCase):
    def test_senior_invoice_uses_vat_exempt_base_and_standard_discount_fields(self):
        source_item = DocumentFixture(
            name="SO-ITEM-1",
            item_code="BURGER",
            qty=1,
            amount=112,
            item_tax_template=None,
        )
        order = DocumentFixture(
            name="SO-001",
            grand_total=112,
            taxes_and_charges=None,
            taxes=[],
            items=[source_item],
            precision=lambda field: 2,
        )
        attempt = DocumentFixture(
            discount_type="SENIOR",
            discount_id_number="SENIOR-123456",
            discount_id_verified=1,
            discount_verified_by="cashier@example.test",
            discount_verified_at=datetime(2026, 1, 1),
        )
        invoice_item = DocumentFixture(so_detail="SO-ITEM-1", qty=1, rate=112)
        invoice = DocumentFixture(
            items=[invoice_item],
            taxes=[{"rate": 12}],
            precision=lambda field: 2,
        )
        invoice.set = lambda field, value: setattr(invoice, field, value)

        def recalculate():
            invoice.net_total = 100
            invoice.discount_amount = 20
            invoice.grand_total = 80

        invoice.calculate_taxes_and_totals = Mock(side_effect=recalculate)
        with patch("crispy_haven.api._is_isolated_demo_environment", return_value=True):
            _apply_senior_pwd_discount(invoice, order, attempt)

        self.assertAlmostEqual(invoice_item.rate, 100, places=6)
        self.assertEqual(invoice.taxes, [])
        self.assertIsNone(invoice.taxes_and_charges)
        self.assertEqual(invoice.apply_discount_on, "Net Total")
        self.assertEqual(invoice.additional_discount_percentage, 20)
        self.assertEqual(invoice.custom_ch_discount_type, "SENIOR")
        self.assertEqual(invoice.custom_ch_discount_id_number, "SENIOR-123456")
        self.assertEqual(invoice.custom_ch_discount_id_verified, 1)
        self.assertEqual(invoice.custom_ch_discount_verified_by, "cashier@example.test")
        self.assertEqual(invoice.custom_ch_discount_verified_at, datetime(2026, 1, 1))
        self.assertEqual(invoice.custom_ch_vat_exempt_sales, 100)
        self.assertEqual(invoice.custom_ch_discount_amount, 20)
        self.assertEqual(invoice.custom_ch_net_amount_payable, 80)
        invoice.calculate_taxes_and_totals.assert_called_once_with()

    @patch("crispy_haven.api.make_sales_invoice")
    def test_demo_invoice_allocates_advance_and_marks_simulation(self, make_invoice):
        invoice = SimpleNamespace(
            update_stock=None,
            allocate_advances_automatically=1,
            advances=["unmatched customer advance"],
            set_advances=Mock(),
            custom_ch_demo_payment=0,
            remarks=None,
        )
        invoice.set = lambda field, value: setattr(invoice, field, value)
        make_invoice.return_value = invoice

        result = _prepare_sales_invoice("SAL-ORD-DEMO", demo_order=True)

        self.assertIs(result, invoice)
        self.assertEqual(invoice.update_stock, 0)
        self.assertEqual(invoice.allocate_advances_automatically, 1)
        self.assertEqual(invoice.advances, ["unmatched customer advance"])
        self.assertEqual(invoice.custom_ch_demo_payment, 1)
        self.assertEqual(invoice.remarks, "SIMULATED — NOT PROVIDER SETTLED")
        invoice.set_advances.assert_called_once_with()
        make_invoice.assert_called_once_with("SAL-ORD-DEMO", ignore_permissions=True)

    @patch("crispy_haven.api.make_sales_invoice")
    def test_paid_invoice_retains_automatic_advance_allocation(self, make_invoice):
        invoice = SimpleNamespace(
            update_stock=None,
            allocate_advances_automatically=0,
            set_advances=Mock(),
        )
        make_invoice.return_value = invoice

        result = _prepare_sales_invoice("SAL-ORD-PAID", demo_order=False)

        self.assertIs(result, invoice)
        self.assertEqual(invoice.update_stock, 0)
        self.assertEqual(invoice.allocate_advances_automatically, 1)
        self.assertEqual(invoice.custom_ch_demo_payment, 0)
        invoice.set_advances.assert_called_once_with()

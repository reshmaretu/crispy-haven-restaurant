import base64
import json
from datetime import datetime
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven import api


class DocumentFixture(SimpleNamespace):
    def __init__(self, values=None, **kwargs):
        super().__init__(**(values or {}), **kwargs)

    def get(self, key, default=None):
        return getattr(self, key, default)


class TestCashierOrderAccess(TestCase):
    def test_list_orders_returns_bounded_cashier_projection_with_line_items(self):
        created_at = datetime(2026, 12, 6, 2, 0)
        row = frappe._dict({
            "name": "SAL-ORD-2026-00009",
            "creation": created_at,
            "custom_ch_public_order_ref": "opaque-ref",
            "custom_ch_restaurant_status": "Preparing",
            "custom_ch_order_type": "Take-out",
            "grand_total": 125,
            "currency": "PHP",
        })
        with (
            patch("crispy_haven.api._require_actor") as require_actor,
            patch("crispy_haven.api._customer_payment_status", return_value="PENDING"),
            patch("crispy_haven.api.frappe.get_doc", return_value=frappe._dict({
                "name": row.name,
                "items": [
                    frappe._dict({
                        "item_code": "ITEM-1",
                        "item_name": "Test item",
                        "qty": 2,
                        "rate": 62.5,
                    })
                ],
            })),
            patch("crispy_haven.api.frappe.get_list", return_value=[row]) as get_list,
        ):
            result = api.list_orders("cashier@example.local")

        self.assertEqual(result, {
            "orders": [{
                "order_id": "SAL-ORD-2026-00009",
                "public_order_number": "opaque-ref",
                "display_order_number": "00009",
                "status": "Preparing",
                "order_type": "Take-out",
                "created_at": "2026-12-06T02:00:00Z",
                "total": 125,
                "currency": "PHP",
                "payment_state": "PENDING",
                "items": [{
                    "item_code": "ITEM-1",
                    "item_name": "Test item",
                    "quantity": 2,
                    "rate": 62.5,
                }],
            }],
            "next_cursor": None,
        })
        require_actor.assert_called_once_with("cashier@example.local", api.CASHIER_ROLES)
        get_list.assert_called_once_with(
            "Sales Order",
            filters=[
                ["custom_ch_client_ref", "is", "set"],
                ["custom_ch_public_order_ref", "is", "set"],
                ["docstatus", "in", [1, 2]],
                ["company", "=", api.COMPANY],
                ["set_warehouse", "=", api.WAREHOUSE],
            ],
            or_filters=None,
            fields=[
                "name",
                "creation",
                "custom_ch_public_order_ref",
                "custom_ch_restaurant_status",
                "custom_ch_order_type",
                "grand_total",
                "currency",
            ],
            order_by="creation desc, name desc",
            limit_page_length=21,
        )

    def test_list_orders_applies_filters_and_stable_cursor_pagination(self):
        created_at = datetime(2026, 12, 6, 2, 0)
        rows = [
            frappe._dict({
                "name": "SO-Z",
                "creation": created_at,
                "custom_ch_public_order_ref": "opaque-ref",
                "custom_ch_restaurant_status": "Preparing",
                "custom_ch_order_type": "Take-out",
                "grand_total": 125,
                "currency": "PHP",
            }),
            frappe._dict({"name": "SO-A", "creation": created_at}),
        ]
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._customer_payment_status", return_value="PENDING"),
            patch("crispy_haven.api.frappe.get_doc", return_value=frappe._dict({
                "name": "SO-Z",
                "items": [
                    frappe._dict({
                        "item_code": "ITEM-1",
                        "item_name": "Test item",
                        "qty": 2,
                        "rate": 62.5,
                    })
                ],
            })),
            patch("crispy_haven.api.frappe.get_list", return_value=rows) as get_list,
            patch("crispy_haven.api._encode_bound_cursor", return_value="next-page") as encode_cursor,
        ):
            result = api.list_orders(
                "cashier@example.local",
                status="Preparing",
                created_from="2026-12-01T00:00:00Z",
                created_to="2026-12-07T00:00:00Z",
                public_order_number="opaque-ref",
                limit=1,
            )

        self.assertEqual(result["next_cursor"], "next-page")
        self.assertEqual(len(result["orders"]), 1)
        self.assertEqual(encode_cursor.call_args.args[:2], (created_at, "SO-Z"))
        self.assertRegex(encode_cursor.call_args.args[2], r"^[0-9a-f]{64}$")
        self.assertEqual(
            get_list.call_args.kwargs["filters"][-4:],
            [
                ["custom_ch_restaurant_status", "=", "Preparing"],
                ["creation", ">=", datetime(2026, 12, 1)],
                ["creation", "<", datetime(2026, 12, 7)],
                ["custom_ch_public_order_ref", "=", "opaque-ref"],
            ],
        )
        self.assertEqual(get_list.call_args.kwargs["limit_page_length"], 2)

    def test_list_orders_rejects_invalid_status_and_unbounded_page_size(self):
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api.frappe.get_list") as get_list,
        ):
            with self.assertRaises(frappe.ValidationError):
                api.list_orders("cashier@example.local", status="Administrator")
            with self.assertRaises(frappe.ValidationError):
                api.list_orders("cashier@example.local", limit=51)

        get_list.assert_not_called()

    def test_list_orders_cursor_uses_creation_and_order_id_tie_break(self):
        created_at = datetime(2026, 12, 6, 2, 0)
        scope = api._bound_cursor_scope(
            "order-query",
            status=None,
            created_from=None,
            created_to=None,
            public_order_number=None,
            sort="creation-desc-name-desc",
        )
        cursor = api._encode_bound_cursor(created_at, "SO-BASE", scope)
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api.frappe.get_list", side_effect=[[], []]) as get_list,
        ):
            result = api.list_orders("cashier@example.local", cursor=cursor, limit=5)

        self.assertEqual(result, {"orders": [], "next_cursor": None})
        self.assertEqual(
            get_list.call_args_list[0].kwargs["filters"][-1],
            ["creation", "<", created_at],
        )
        self.assertEqual(
            get_list.call_args_list[1].kwargs["filters"][-2:],
            [["creation", "=", created_at], ["name", "<", "SO-BASE"]],
        )
        self.assertEqual(
            get_list.call_args_list[0].kwargs["order_by"],
            "creation desc, name desc",
        )
        self.assertEqual(get_list.call_args_list[0].kwargs["limit_page_length"], 6)

    def test_order_query_cursor_is_bound_to_filters(self):
        created_at = datetime(2026, 12, 6, 2, 0)
        scope = api._bound_cursor_scope(
            "order-query",
            status="Preparing",
            created_from=None,
            created_to=None,
            public_order_number=None,
            sort="creation-desc-name-desc",
        )
        cursor = api._encode_bound_cursor(created_at, "SO-BASE", scope)
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api.frappe.get_list") as get_list,
        ):
            with self.assertRaises(frappe.ValidationError):
                api.list_orders("cashier@example.local", status="Ready", cursor=cursor)

        get_list.assert_not_called()

    def test_order_query_rejects_minute_only_timestamps(self):
        with self.assertRaises(frappe.ValidationError):
            api._parse_utc_query_datetime("2026-12-13T20:00Z", "createdFrom")

    def test_status_history_reads_only_order_scoped_minimal_transition_data(self):
        order = frappe._dict({
            "name": "SO-TEST",
            "company": api.COMPANY,
            "set_warehouse": api.WAREHOUSE,
            "check_permission": Mock(),
        })
        comments = [
            frappe._dict({
                "name": "COMMENT-1",
                "creation": datetime(2026, 12, 6, 1, 0),
                "content": json.dumps({
                    "event": "order_created",
                    "status": "Awaiting Payment",
                    "occurred_at_utc": "2026-12-06T01:00:00Z",
                    "actor_user": "private-user@example.test",
                    "details": "private details",
                }),
            }),
            frappe._dict({
                "name": "COMMENT-2",
                "creation": datetime(2026, 12, 6, 2, 0),
                "content": json.dumps({
                    "event": "ready",
                    "occurred_at_utc": "2026-12-06T02:00:00+00:00",
                    "actor_user": "private-user@example.test",
                }),
            }),
            frappe._dict({
                "name": "COMMENT-3",
                "creation": datetime(2026, 12, 6, 2, 30),
                "content": json.dumps({
                    "event": "kitchen_checklist_updated",
                    "status": "Preparing",
                    "occurred_at_utc": "2026-12-06T02:30:00Z",
                }),
            }),
        ]
        with (
            patch("crispy_haven.api._require_actor") as require_actor,
            patch("crispy_haven.api.frappe.get_doc", return_value=order),
            patch("crispy_haven.api.frappe.get_list", return_value=comments) as get_list,
        ):
            result = api.get_order_status_history("SO-TEST", "cashier@example.local")

        self.assertEqual(result, {
            "events": [
                {
                    "event_id": "COMMENT-1",
                    "status": "Awaiting Payment",
                    "occurred_at_utc": "2026-12-06T01:00:00Z",
                },
                {
                    "event_id": "COMMENT-2",
                    "status": "Ready",
                    "occurred_at_utc": "2026-12-06T02:00:00Z",
                },
            ],
            "next_cursor": None,
        })
        require_actor.assert_called_once_with("cashier@example.local", api.CASHIER_ROLES)
        order.check_permission.assert_called_once_with("read")
        get_list.assert_called_once_with(
            "Comment",
            filters=[
                ["reference_doctype", "=", "Sales Order"],
                ["reference_name", "=", "SO-TEST"],
                ["comment_type", "=", "Info"],
                ["content", "like", '%"occurred_at_utc"%'],
            ],
            or_filters=None,
            fields=["name", "creation", "content"],
            order_by="creation asc, name asc",
            limit_page_length=21,
        )

    def test_status_history_cursor_is_bound_to_the_requested_order(self):
        created_at = datetime(2026, 12, 6, 2, 0)
        scope = api._bound_cursor_scope(
            "order-status-history",
            sales_order="SO-ONE",
            sort="creation-asc-name-asc",
        )
        cursor = api._encode_bound_cursor(created_at, "COMMENT-1", scope)
        order = frappe._dict({
            "name": "SO-TWO",
            "company": api.COMPANY,
            "set_warehouse": api.WAREHOUSE,
            "check_permission": Mock(),
        })
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api.frappe.get_doc", return_value=order),
            patch("crispy_haven.api.frappe.get_list") as get_list,
        ):
            with self.assertRaises(frappe.ValidationError):
                api.get_order_status_history(
                    "SO-TWO",
                    "cashier@example.local",
                    cursor=cursor,
                )

        get_list.assert_not_called()

    def test_status_history_fails_closed_outside_the_authorized_company_scope(self):
        order = frappe._dict({
            "name": "SO-OTHER",
            "company": "Other Company",
            "set_warehouse": api.WAREHOUSE,
            "check_permission": Mock(),
        })
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api.frappe.get_doc", return_value=order),
            patch("crispy_haven.api.frappe.get_list") as get_list,
        ):
            with self.assertRaises(frappe.PermissionError):
                api.get_order_status_history("SO-OTHER", "cashier@example.local")

        order.check_permission.assert_called_once_with("read")
        get_list.assert_not_called()

    def test_receipt_is_cashier_scoped_and_excludes_payment_and_actor_identifiers(self):
        order = frappe._dict({
            "name": "SO-TEST",
            "company": api.COMPANY,
            "set_warehouse": api.WAREHOUSE,
            "custom_ch_sales_invoice": "INV-TEST",
            "custom_ch_payment_attempt": "PA-TEST",
            "custom_ch_demo_payment": 1,
            "custom_ch_public_order_ref": "opaque-ref",
            "check_permission": Mock(),
        })
        invoice = DocumentFixture({
            "name": "INV-TEST",
            "docstatus": 1,
            "outstanding_amount": 0,
            "custom_ch_demo_payment": 1,
            "creation": datetime(2026, 12, 6, 2, 0),
            "precision": Mock(return_value=2),
            "items": [frappe._dict({
                "item_code": "BURGER",
                "item_name": "Burger",
                "qty": 1,
                "rate": 100,
                "amount": 100,
            })],
            "currency": "PHP",
            "net_total": 100,
            "total_taxes_and_charges": 0,
            "grand_total": 100,
        })
        attempt = frappe._dict({
            "sales_order": order.name,
            "sales_invoice": invoice.name,
            "payment_entry": "PE-INTERNAL",
            "payment_method": "Card",
            "amount": 100,
            "change_due": 0,
        })
        receipt_docs = {
            ("Sales Order", order.name): order,
            ("Sales Invoice", invoice.name): invoice,
            ("Payment Attempt", "PA-TEST"): attempt,
        }
        with (
            patch("crispy_haven.api._require_actor") as require_actor,
            patch(
                "crispy_haven.api.frappe.get_doc",
                side_effect=lambda doctype, name: receipt_docs[(doctype, name)],
            ) as get_doc,
            patch("crispy_haven.api._invoice_has_reconciled_advance", return_value=True),
        ):
            result = api.get_receipt("SO-TEST", "cashier@example.local")

        # Frappe may load System Settings internally while formatting
        # currency/date values. Assert the receipt's business-document reads
        # without coupling this contract to that framework-level cache lookup.
        business_reads = [
            (call.args[0], call.args[1])
            for call in get_doc.call_args_list
            if call.args[0] in {"Sales Order", "Sales Invoice", "Payment Attempt"}
        ]
        self.assertEqual(
            business_reads,
            [
                ("Sales Order", order.name),
                ("Sales Invoice", invoice.name),
                ("Payment Attempt", "PA-TEST"),
            ],
        )
        self.assertEqual(result["public_order_number"], "opaque-ref")
        self.assertEqual(result["sales_invoice"], "INV-TEST")
        self.assertEqual(result["issued_at_utc"], "2026-12-06T02:00:00Z")
        self.assertEqual(
            result["tenders"],
            [{
                "method": "Card",
                "amount": 100,
                "gross_total": 100,
                "discount_type": "NONE",
                "discount_id_number": "",
                "discount_id_verified": False,
                "vat_exempt_sales": 0,
                "discount_amount": 0,
                "net_amount_payable": 100,
                "cash_tendered": None,
                "change_due": 0,
            }],
        )
        self.assertTrue(result["simulated"])
        self.assertNotIn("payment_entry", result)
        self.assertNotIn("payment_actor", result)
        require_actor.assert_called_once_with("cashier@example.local", api.CASHIER_ROLES)
        order.check_permission.assert_called_once_with("read")

    @patch(
        "crispy_haven.api._serialize_kitchen_queue_order",
        side_effect=lambda order: {
            "id": order.name,
            "status": order.custom_ch_restaurant_status,
        },
    )
    @patch("crispy_haven.api.frappe.get_doc")
    @patch("crispy_haven.api.frappe.get_all")
    @patch("crispy_haven.api._require_actor")
    def test_kitchen_queue_uses_fifo_scope_and_default_page_size(
        self, require_actor, get_all, get_doc, serialize_order
    ):
        created_at = datetime(2026, 12, 6, 2, 0)
        get_all.return_value = [frappe._dict({"name": "SO-READY", "creation": created_at})]
        get_doc.return_value = frappe._dict(
            {"name": "SO-READY", "custom_ch_restaurant_status": "Ready"}
        )

        result = api.get_kitchen_queue("kitchen@example.local")

        self.assertEqual(
            result,
            {"orders": [{"id": "SO-READY", "status": "Ready"}], "next_cursor": None},
        )
        require_actor.assert_called_once_with("kitchen@example.local", api.KITCHEN_ROLES)
        get_all.assert_called_once_with(
            "Sales Order",
            filters={
                "docstatus": 1,
                "set_warehouse": api.WAREHOUSE,
                "custom_ch_public_order_ref": ["is", "set"],
                "custom_ch_restaurant_status": ["in", ["Awaiting Kitchen", "Preparing", "Ready"]],
            },
            or_filters=None,
            fields=["name", "creation"],
            order_by="creation asc, name asc",
            limit_page_length=21,
        )
        serialize_order.assert_called_once()

    @patch("crispy_haven.api._encode_kitchen_cursor", return_value="next-page")
    @patch("crispy_haven.api._serialize_kitchen_queue_order", side_effect=lambda order: {"id": order.name})
    @patch("crispy_haven.api.frappe.get_doc")
    @patch("crispy_haven.api.frappe.get_all")
    @patch("crispy_haven.api._require_actor")
    def test_kitchen_queue_cursor_uses_creation_and_order_id_tie_break(
        self, _require_actor, get_all, get_doc, serialize_order, encode_cursor
    ):
        created_at = datetime(2026, 12, 6, 2, 0)
        cursor_data = json.dumps(
            [created_at.isoformat(timespec="microseconds"), "SO-BASE"],
            separators=(",", ":"),
        ).encode("utf-8")
        cursor = base64.urlsafe_b64encode(cursor_data).decode("ascii").rstrip("=")
        get_all.return_value = [
            frappe._dict({"name": "SO-A", "creation": created_at}),
            frappe._dict({"name": "SO-B", "creation": created_at}),
        ]
        get_doc.return_value = frappe._dict({"name": "SO-A"})

        result = api.get_kitchen_queue("kitchen@example.local", cursor=cursor, limit=1)

        self.assertEqual(result, {"orders": [{"id": "SO-A"}], "next_cursor": "next-page"})
        get_all.assert_called_once_with(
            "Sales Order",
            filters={
                "docstatus": 1,
                "set_warehouse": api.WAREHOUSE,
                "custom_ch_public_order_ref": ["is", "set"],
                "custom_ch_restaurant_status": ["in", ["Awaiting Kitchen", "Preparing", "Ready"]],
            },
            or_filters=[
                {"creation": [">", created_at]},
                {"creation": created_at, "name": [">", "SO-BASE"]},
            ],
            fields=["name", "creation"],
            order_by="creation asc, name asc",
            limit_page_length=2,
        )
        encode_cursor.assert_called_once_with(created_at, "SO-A")
        get_doc.assert_called_once_with("Sales Order", "SO-A")
        serialize_order.assert_called_once()

    @patch("crispy_haven.api.frappe.get_all")
    @patch("crispy_haven.api._require_actor")
    def test_kitchen_queue_rejects_page_sizes_over_the_approved_maximum(
        self, _require_actor, get_all
    ):
        with self.assertRaises(frappe.ValidationError):
            api.get_kitchen_queue("kitchen@example.local", limit=51)

        _require_actor.assert_called_once_with("kitchen@example.local", api.KITCHEN_ROLES)
        get_all.assert_not_called()

    @patch("crispy_haven.api.frappe.get_all")
    def test_kitchen_queue_serialization_contains_only_minimal_workflow_data(self, get_all):
        order = DocumentFixture(
            {
                "name": "SAL-ORD-2026-00009",
                "custom_ch_public_order_ref": "opaque-ref",
                "custom_ch_restaurant_status": "Preparing",
                "custom_ch_order_type": "Take-out",
                "creation": datetime(2026, 12, 6, 2, 0),
                "customer": "Private customer",
                "grand_total": 9999,
                "items": [
                    frappe._dict(
                        {
                            "name": "SOI-1",
                            "item_code": "ITEM-1",
                            "item_name": "Test item",
                            "qty": 2,
                        }
                    )
                ],
            }
        )
        get_all.return_value = [
            frappe._dict(
                {
                    "name": "KCI-1",
                    "sales_order_item": "SOI-1",
                    "task_label": "Prepare",
                    "is_required": 1,
                    "is_complete": 0,
                    "idx": 1,
                }
            )
        ]

        result = api._serialize_kitchen_queue_order(order)

        self.assertEqual(
            result,
            {
                "order_id": "SAL-ORD-2026-00009",
                "public_order_number": "opaque-ref",
                "display_order_number": "00009",
                "status": "Preparing",
                "order_type": "Take-out",
                "created_at": "2026-12-06T02:00:00Z",
                "items": [
                    {
                        "item_code": "ITEM-1",
                        "item_name": "Test item",
                        "quantity": 2,
                        "checklists": [
                            {
                                "id": "KCI-1",
                                "task_label": "Prepare",
                                "is_required": True,
                                "is_complete": False,
                                "position": 1,
                            }
                        ],
                    }
                ],
            },
        )
        self.assertNotIn("customer", result)
        self.assertNotIn("grand_total", result)

    @patch("crispy_haven.api.frappe.db.sql")
    def test_public_status_snapshot_contains_only_approved_categories_and_fields(self, sql):
        sql.return_value = [
            frappe._dict(
                {
                    "name": "SAL-ORD-2026-00009",
                    "custom_ch_public_order_ref": "opaque-ref",
                    "custom_ch_restaurant_status": "Ready",
                    "custom_ch_public_status_version": 4,
                }
            ),
            frappe._dict(
                {
                    "name": "SAL-ORD-2026-00010",
                    "custom_ch_public_order_ref": "terminal-ref",
                    "custom_ch_restaurant_status": "Completed",
                    "custom_ch_public_status_version": 8,
                }
            ),
        ]

        result = api.get_public_status_snapshot()

        self.assertEqual(
            result["orders"],
            [{
                "public_order_number": "opaque-ref",
                "display_order_number": "00009",
                "category": "READY",
                "version": 4,
            }],
        )
        self.assertEqual(set(result), {"generated_at", "orders"})
        sql.assert_called_once()
        self.assertIn("ORDER BY creation ASC, name ASC", sql.call_args.args[0])

    @patch("crispy_haven.api._serialize_order")
    @patch("crispy_haven.api.frappe.get_doc")
    def test_get_order_checks_document_permission(self, get_doc, serialize_order):
        order = frappe._dict({
            "name": "SO-TEST",
            "company": api.COMPANY,
            "set_warehouse": api.WAREHOUSE,
        })
        order.check_permission = Mock()
        get_doc.return_value = order
        serialize_order.return_value = {"id": "SO-TEST"}

        result = api.get_order("SO-TEST")

        self.assertEqual(result, {"id": "SO-TEST"})
        order.check_permission.assert_called_once_with("read")
        serialize_order.assert_called_once_with(order)

    @patch("crispy_haven.api.frappe.get_doc")
    def test_get_order_rejects_a_different_warehouse(self, get_doc):
        order = frappe._dict({"name": "SO-OTHER", "set_warehouse": "Other Warehouse"})
        order.check_permission = Mock()
        get_doc.return_value = order

        with self.assertRaises(frappe.PermissionError):
            api.get_order("SO-OTHER")

        order.check_permission.assert_called_once_with("read")


class TestOrderTransitionRequests(TestCase):
    def test_transition_request_requires_reason_and_valid_idempotency_key(self):
        order = frappe._dict({"name": "SO-TEST"})
        with self.assertRaises(frappe.ValidationError):
            api._validate_order_transition_request(order, "void", "", "valid-key-001")
        with self.assertRaises(frappe.ValidationError):
            api._validate_order_transition_request(order, "reject", "x" * 501, "valid-key-001")
        with self.assertRaises(frappe.ValidationError):
            api._validate_order_transition_request(order, "void", "Customer request", "short")

        reason, key_hash, payload_hash = api._validate_order_transition_request(
            order,
            "void",
            " Customer request ",
            "valid-key-001",
        )
        self.assertEqual(reason, "Customer request")
        self.assertEqual(len(key_hash), 64)
        self.assertEqual(len(payload_hash), 64)

    def test_submitted_advance_blocks_void_before_mutation(self):
        order = frappe._dict({
            "name": "SO-PAID-VOID",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "custom_ch_stock_entry": None,
            "custom_ch_sales_invoice": None,
            "flags": frappe._dict(),
            "db_set": Mock(),
            "cancel": Mock(),
        })
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("Customer request", "key-hash", "payload-hash"),
            ),
            patch("crispy_haven.api._find_order_transition_replay", return_value=None),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=250),
        ):
            with self.assertRaisesRegex(frappe.ValidationError, "manual payment reconciliation"):
                api.void_order(
                    order.name,
                    "Customer request",
                    "void-key-001",
                    "cashier@example.test",
                )

        order.db_set.assert_not_called()
        order.cancel.assert_not_called()

    def test_paid_rejection_preserves_advance_and_releases_stock_reservation(self):
        order = DocumentFixture({
            "name": "SO-PAID-REJECT",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Kitchen",
            "custom_ch_stock_entry": None,
            "custom_ch_sales_invoice": None,
            "items": [
                frappe._dict({
                    "item_code": "STOCK-ITEM",
                    "warehouse": api.WAREHOUSE,
                    "is_stock_item": 1,
                })
            ],
            "flags": frappe._dict(),
            "db_set": Mock(),
            "cancel": Mock(),
            "cancel_stock_reservation_entries": Mock(),
        })
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("Unavailable", "key-hash", "payload-hash"),
            ),
            patch("crispy_haven.api._find_order_transition_replay", return_value=None),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=250),
            patch("crispy_haven.api._cancel_order_stock_reservations") as cancel_reservations,
            patch("crispy_haven.api._refresh_order_reserved_quantities") as refresh_reserved,
            patch(
                "crispy_haven.api._record_event",
                return_value={"occurred_at_utc": "2026-12-09T02:00:00Z"},
            ) as record_event,
            patch("crispy_haven.api.frappe.get_all", return_value=[{"name": "SRE-PAID-REJECT"}]),
        ):
            result = api.reject_order(
                order.name,
                "Unavailable",
                "reject-key-001",
                "kitchen@example.test",
            )

        self.assertEqual(result, {
            "order_id": order.name,
            "status": "Rejected",
            "updated_at": "2026-12-09T02:00:00Z",
        })
        order.db_set.assert_called_once()
        saved_fields = order.db_set.call_args.args[0]
        self.assertEqual(saved_fields["custom_ch_restaurant_status"], "Rejected")
        self.assertIsNotNone(saved_fields["custom_ch_kitchen_rejected_at"])
        self.assertEqual(saved_fields["custom_ch_kitchen_rejected_by"], "kitchen@example.test")
        self.assertEqual(saved_fields["custom_ch_kitchen_rejection_reason"], "Unavailable")
        self.assertTrue(order.flags.ignore_permissions)
        cancel_reservations.assert_called_once_with(order, [{"name": "SRE-PAID-REJECT"}])
        order.cancel_stock_reservation_entries.assert_not_called()
        refresh_reserved.assert_called_once_with(order, {("STOCK-ITEM", api.WAREHOUSE)})
        order.cancel.assert_not_called()
        record_event.assert_called_once_with(
            order,
            "kitchen_rejected",
            {
                "reason": "Unavailable",
                "submitted_advance_amount": 250,
                "payment_reconciliation_required": True,
                "idempotency_key_hash": "key-hash",
                "payload_hash": "payload-hash",
            },
            "kitchen@example.test",
        )

    def test_unpaid_rejection_cancels_sales_order_and_records_reason(self):
        order = frappe._dict({
            "name": "SO-UNPAID-REJECT",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Kitchen",
            "custom_ch_stock_entry": None,
            "custom_ch_sales_invoice": None,
            "flags": frappe._dict(),
            "db_set": Mock(),
            "cancel": Mock(),
        })
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("Unavailable", "key-hash", "payload-hash"),
            ),
            patch("crispy_haven.api._find_order_transition_replay", return_value=None),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=0),
            patch(
                "crispy_haven.api._record_event",
                return_value={"occurred_at_utc": "2026-12-09T02:00:00Z"},
            ) as record_event,
        ):
            api.reject_order(
                order.name,
                "Unavailable",
                "reject-key-001",
                "kitchen@example.test",
            )

        order.cancel.assert_called_once_with()
        self.assertTrue(order.flags.ignore_permissions)
        self.assertEqual(order.flags.ch_cancellation_reason, "kitchen_rejection")
        self.assertEqual(
            record_event.call_args.args[2]["reason"],
            "Unavailable",
        )
        self.assertEqual(record_event.call_args.args[2]["submitted_advance_amount"], 0)

    def test_unpaid_void_cancels_sales_order_and_records_audit(self):
        order = frappe._dict({
            "name": "SO-UNPAID-VOID",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "custom_ch_stock_entry": None,
            "custom_ch_sales_invoice": None,
            "flags": frappe._dict(),
            "db_set": Mock(),
            "cancel": Mock(),
        })
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("Customer request", "key-hash", "payload-hash"),
            ),
            patch("crispy_haven.api._find_order_transition_replay", return_value=None),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=0),
            patch(
                "crispy_haven.api._record_event",
                return_value={"occurred_at_utc": "2026-12-09T02:00:00Z"},
            ) as record_event,
        ):
            result = api.void_order(
                order.name,
                "Customer request",
                "void-key-001",
                "cashier@example.test",
            )

        self.assertEqual(result, {
            "order_id": order.name,
            "status": "Voided",
            "updated_at": "2026-12-09T02:00:00Z",
        })
        order.db_set.assert_called_once_with(
            "custom_ch_restaurant_status", "Voided", update_modified=False
        )
        order.cancel.assert_called_once_with()
        self.assertTrue(order.flags.ignore_permissions)
        self.assertEqual(order.flags.ch_cancellation_reason, "cashier_void")
        record_event.assert_called_once()

    def test_void_replays_exact_transition_without_repeating_mutation(self):
        order = frappe._dict({"name": "SO-VOID"})
        order.cancel = Mock()
        replay = {"order_id": order.name, "status": "Voided", "updated_at": "2026-12-06T02:00:00Z"}
        with (
            patch("crispy_haven.api._require_actor") as require_actor,
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("Customer request", "key-hash", "payload-hash"),
            ) as validate_request,
            patch(
                "crispy_haven.api._find_order_transition_replay",
                return_value=replay,
            ) as find_replay,
        ):
            result = api.void_order(
                order.name,
                "Customer request",
                "void-key-001",
                "cashier@example.test",
            )

        self.assertEqual(result, replay)
        require_actor.assert_called_once_with("cashier@example.test", api.CASHIER_ROLES)
        validate_request.assert_called_once_with(
            order,
            "void",
            "Customer request",
            "void-key-001",
        )
        find_replay.assert_called_once_with(order, "voided", "key-hash", "payload-hash")
        order.cancel.assert_not_called()

    def test_reject_replays_exact_transition_without_repeating_mutation(self):
        order = frappe._dict({"name": "SO-REJECT"})
        order.cancel = Mock()
        replay = {"order_id": order.name, "status": "Rejected", "updated_at": "2026-12-06T02:00:00Z"}
        with (
            patch("crispy_haven.api._require_actor") as require_actor,
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._check_order_read_permission"),
            patch(
                "crispy_haven.api._validate_order_transition_request",
                return_value=("Unavailable", "key-hash", "payload-hash"),
            ) as validate_request,
            patch(
                "crispy_haven.api._find_order_transition_replay",
                return_value=replay,
            ) as find_replay,
        ):
            result = api.reject_order(
                order.name,
                "Unavailable",
                "reject-key-001",
                "kitchen@example.test",
            )

        self.assertEqual(result, replay)
        require_actor.assert_called_once_with("kitchen@example.test", api.KITCHEN_ROLES)
        validate_request.assert_called_once_with(
            order,
            "reject",
            "Unavailable",
            "reject-key-001",
        )
        find_replay.assert_called_once_with(order, "kitchen_rejected", "key-hash", "payload-hash")
        order.cancel.assert_not_called()


class TestOrderModification(TestCase):
    def make_order(self, items):
        return DocumentFixture({
            "name": "SO-MODIFY",
            "docstatus": 1,
            "custom_ch_restaurant_status": "Awaiting Payment",
            "custom_ch_stock_entry": None,
            "custom_ch_sales_invoice": None,
            "custom_ch_demo_payment": 0,
            "grand_total": 250,
            "delivery_date": "2026-12-09",
            "flags": frappe._dict(),
            "items": items,
            "precision": Mock(return_value=2),
            "set": Mock(),
        })

    def test_unchanged_mixed_stock_modification_replays_without_mutation(self):
        order = self.make_order([
            frappe._dict({
                "item_code": "STOCK-ITEM", "qty": 1, "warehouse": api.WAREHOUSE,
                "reserve_stock": 1, "is_stock_item": 1,
            }),
            frappe._dict({
                "item_code": "NON-STOCK-ITEM", "qty": 2, "warehouse": api.WAREHOUSE,
                "reserve_stock": 0, "is_stock_item": 0,
            }),
        ])
        item_details = {
            "STOCK-ITEM": frappe._dict({"disabled": 0, "is_sales_item": 1, "is_stock_item": 1}),
            "NON-STOCK-ITEM": frappe._dict({"disabled": 0, "is_sales_item": 1, "is_stock_item": 0}),
        }
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._sales_order_advance_amount", return_value=0),
            patch("crispy_haven.api._serialize_order", return_value={"id": order.name}),
            patch("crispy_haven.api._record_event") as record_event,
            patch("crispy_haven.api.frappe.get_all") as get_all,
            patch(
                "crispy_haven.api.frappe.db.get_value",
                side_effect=lambda doctype, name, *args, **kwargs: item_details[name],
            ),
        ):
            result = api.modify_order(
                order.name,
                [
                    {"item_code": "NON-STOCK-ITEM", "qty": 2},
                    {"item_code": "STOCK-ITEM", "qty": 1},
                ],
                "cashier@example.test",
            )

        self.assertEqual(result, {"id": order.name})
        order.set.assert_not_called()
        get_all.assert_not_called()
        record_event.assert_not_called()

    def test_changed_non_stock_modification_does_not_request_stock_reservation(self):
        order = self.make_order([
            frappe._dict({
                "item_code": "NON-STOCK-ITEM", "qty": 1, "warehouse": api.WAREHOUSE,
                "reserve_stock": 0, "is_stock_item": 0,
            }),
        ])

        def clear_items(field, value):
            self.assertEqual((field, value), ("items", []))
            order.items = []

        order.set.side_effect = clear_items
        order.append = Mock(side_effect=lambda field, values: order.items.append(frappe._dict(values)))
        order.set_missing_values = Mock()
        order.calculate_taxes_and_totals = Mock()
        order.cancel_stock_reservation_entries = Mock()
        order.save = Mock()
        order.reload = Mock()
        order._create_stock_reservation_entries = Mock()
        item = frappe._dict({"disabled": 0, "is_sales_item": 1, "is_stock_item": 0})
        with (
            patch("crispy_haven.api._require_actor"),
            patch("crispy_haven.api._lock_sales_order", return_value=order),
            patch("crispy_haven.api._cancel_active_order_stock_reservations") as cancel_reservations,
            patch("crispy_haven.api._sales_order_advance_amount", return_value=0),
            patch("crispy_haven.api._serialize_order", return_value={"id": order.name}),
            patch("crispy_haven.api._refresh_order_reserved_quantities"),
            patch("crispy_haven.api._assert_full_reservation"),
            patch("crispy_haven.api._replace_uncompleted_checklists"),
            patch("crispy_haven.api._record_event") as record_event,
            patch("crispy_haven.api.frappe.get_all", return_value=[]),
            patch("crispy_haven.api.frappe.db.get_value", return_value=item),
        ):
            result = api.modify_order(
                order.name,
                [{"item_code": "NON-STOCK-ITEM", "qty": 2}],
                "cashier@example.test",
            )

        self.assertEqual(result, {"id": order.name})
        self.assertEqual(len(order.items), 1)
        self.assertEqual(order.items[0].reserve_stock, 0)
        self.assertTrue(order.flags.ignore_permissions)
        cancel_reservations.assert_called_once_with(order)
        order.cancel_stock_reservation_entries.assert_not_called()
        record_event.assert_called_once()

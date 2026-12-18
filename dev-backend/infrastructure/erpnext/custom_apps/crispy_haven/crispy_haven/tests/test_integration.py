from unittest import TestCase

import frappe
from frappe.tests.utils import load_test_records_for
from frappe.utils import add_days, nowdate

from erpnext.accounts.doctype.payment_entry.payment_entry import get_payment_entry
from erpnext.selling.doctype.sales_order.sales_order import make_sales_invoice


def make_customer(customer_name):
    if not frappe.db.exists("Customer", customer_name):
        frappe.get_doc(
            {
                "doctype": "Customer",
                "customer_name": customer_name,
                "customer_type": "Company",
                "customer_group": "All Customer Groups",
                "territory": "All Territories",
            }
        ).insert(ignore_permissions=True)
    return customer_name


def make_item(item_code, extra=None):
    if frappe.db.exists("Item", item_code):
        return frappe.get_doc("Item", item_code)
    values = {
        "doctype": "Item",
        "item_code": item_code,
        "item_name": item_code,
        "item_group": "All Item Groups",
        "stock_uom": "Nos",
        "is_stock_item": 1,
        "is_sales_item": 1,
        "is_purchase_item": 1,
    }
    values.update(extra or {})
    item = frappe.get_doc(values)
    item.insert(ignore_permissions=True)
    return item


def create_warehouse(warehouse_name, company):
    abbr = frappe.db.get_value("Company", company, "abbr")
    warehouse_name_full = f"{warehouse_name} - {abbr}"
    if frappe.db.exists("Warehouse", warehouse_name_full):
        return warehouse_name_full
    parent = f"_Test Warehouse Group - {abbr}"
    if not frappe.db.exists("Warehouse", parent):
        parent = f"All Warehouses - {abbr}"
    frappe.get_doc(
        {
            "doctype": "Warehouse",
            "warehouse_name": warehouse_name,
            "company": company,
            "parent_warehouse": parent,
            "is_group": 0,
        }
    ).insert(ignore_permissions=True)
    return warehouse_name_full


def create_account(account_name, account_type, company, parent_account):
    abbr = frappe.db.get_value("Company", company, "abbr")
    account_name_full = f"{account_name} - {abbr}"
    if frappe.db.exists("Account", account_name_full):
        return account_name_full
    frappe.get_doc(
        {
            "doctype": "Account",
            "account_name": account_name,
            "company": company,
            "parent_account": parent_account,
            "account_type": account_type,
            "is_group": 0,
        }
    ).insert(ignore_permissions=True)
    return account_name_full


def make_sales_order(**args):
    company = args.get("company") or "_Test Company"
    order = frappe.new_doc("Sales Order")
    order.company = company
    order.customer = args.get("customer") or "_Test Customer"
    order.currency = args.get("currency") or frappe.db.get_value(
        "Company", company, "default_currency"
    )
    order.selling_price_list = args.get("selling_price_list") or "_Test Price List"
    order.transaction_date = args.get("transaction_date") or nowdate()
    order.delivery_date = add_days(order.transaction_date, 10)
    order.set_warehouse = ""
    order.po_no = ""
    order.is_subcontracted = 0
    order.append(
        "items",
        {
            "item_code": args.get("item") or args.get("item_code") or "_Test Item",
            "warehouse": args.get("warehouse") or "_Test Warehouse - _TC",
            "qty": args.get("qty") if args.get("qty") is not None else 10,
            "rate": args.get("rate") if args.get("rate") is not None else 100,
        },
    )
    order.insert()
    if not args.get("do_not_submit"):
        order.submit()
    return order


class TestERPNextIntegration(TestCase):
    @classmethod
    def setUpClass(cls):
        if not frappe.db.exists("Warehouse Type", "Transit"):
            frappe.get_doc(
                {
                    "doctype": "Warehouse Type",
                    "name": "Transit",
                    "description": "Goods in transit",
                }
            ).insert(ignore_permissions=True)

        if not frappe.db.exists("Company", "_Test Company"):
            company = next(
                record
                for record in load_test_records_for("Company")["Company"]
                if record.get("company_name") == "_Test Company"
            )
            company.pop("default_holiday_list", None)
            company["country"] = "Philippines"
            company["default_currency"] = "PHP"
            frappe.get_doc(company).insert(ignore_permissions=True)

        if not frappe.db.exists("Price List", "_Test Price List"):
            frappe.get_doc(
                {
                    "doctype": "Price List",
                    "price_list_name": "_Test Price List",
                    "currency": frappe.db.get_value("Company", "_Test Company", "default_currency"),
                    "selling": 1,
                    "buying": 0,
                }
            ).insert()

        if not frappe.db.exists("Customer Group", "All Customer Groups"):
            frappe.get_doc(
                {
                    "doctype": "Customer Group",
                    "customer_group_name": "All Customer Groups",
                    "is_group": 1,
                }
            ).insert(ignore_permissions=True)

        if not frappe.db.exists("Territory", "All Territories"):
            frappe.get_doc(
                {
                    "doctype": "Territory",
                    "territory_name": "All Territories",
                    "is_group": 1,
                }
            ).insert(ignore_permissions=True)

        if not frappe.db.exists("Customer", "_Test Customer"):
            make_customer("_Test Customer")

        if not frappe.db.exists("Warehouse", "_Test Warehouse - _TC"):
            if not frappe.db.exists("Warehouse", "_Test Warehouse Group - _TC"):
                frappe.get_doc(
                    {
                        "doctype": "Warehouse",
                        "warehouse_name": "_Test Warehouse Group",
                        "company": "_Test Company",
                        "parent_warehouse": "All Warehouses - _TC",
                        "is_group": 1,
                    }
                ).insert()
            create_warehouse("_Test Warehouse", company="_Test Company")

        if not frappe.db.exists("Item", "_Test Item"):
            make_item("_Test Item", {"is_stock_item": 1})

        if not frappe.db.exists("Account", "_Test Cash - _TC"):
            create_account(
                account_name="_Test Cash",
                account_type="Cash",
                company="_Test Company",
                parent_account="Cash - _TC",
            )

        frappe.db.commit()

    def tearDown(self):
        frappe.db.rollback()
        frappe.local.request_cache.clear()
        if hasattr(frappe.local, "future_sle"):
            frappe.local.future_sle.clear()

    def test_sales_order_advance_submit_and_cancel(self):
        sales_order = make_sales_order(qty=1, rate=100)
        payment_entry = get_payment_entry(
            "Sales Order",
            sales_order.name,
            bank_account="_Test Cash - _TC",
        )
        payment_entry.insert()
        payment_entry.submit()

        self.assertEqual(frappe.db.get_value("Sales Order", sales_order.name, "advance_paid"), 100)
        advance_rows = frappe.get_all(
            "Payment Entry Reference",
            filters={
                "reference_doctype": "Sales Order",
                "reference_name": sales_order.name,
                "docstatus": 1,
            },
            fields=["allocated_amount"],
        )
        self.assertTrue(advance_rows)
        self.assertGreaterEqual(sum(row.allocated_amount for row in advance_rows), 100)

        payment_entry.cancel()
        self.assertEqual(frappe.db.get_value("Sales Order", sales_order.name, "advance_paid"), 0)

    def test_sales_order_cancellation_with_advance_requires_payment_reversal(self):
        sales_order = make_sales_order(qty=1, rate=100)
        payment_entry = get_payment_entry(
            "Sales Order",
            sales_order.name,
            bank_account="_Test Cash - _TC",
        )
        payment_entry.insert()
        payment_entry.submit()

        sales_order.reload()
        with self.assertRaises(frappe.ValidationError):
            sales_order.cancel()

        payment_entry.reload()
        payment_entry.cancel()
        sales_order.reload()
        sales_order.flags.ch_cancellation_reason = "erpnext_integration_test"
        sales_order.cancel()
        sales_order.reload()
        self.assertEqual(sales_order.docstatus, 2)
        self.assertEqual(frappe.db.get_value("Sales Order", sales_order.name, "advance_paid"), 0)

    def test_submitted_invoice_reconciles_submitted_sales_order_advance(self):
        sales_order = make_sales_order(qty=1, rate=100)
        payment_entry = get_payment_entry(
            "Sales Order",
            sales_order.name,
            bank_account="_Test Cash - _TC",
        )
        payment_entry.insert()
        payment_entry.submit()

        invoice = make_sales_invoice(sales_order.name)
        invoice.update_stock = 0
        invoice.allocate_advances_automatically = 1
        invoice.set_advances()
        invoice.insert()
        invoice.submit()
        invoice.reload()

        allocations = [
            row
            for row in frappe.get_all(
                "Sales Invoice Advance",
                filters={"parent": invoice.name},
                fields=["reference_name", "allocated_amount"],
            )
            if row.reference_name == payment_entry.name
        ]
        self.assertTrue(allocations)
        self.assertGreaterEqual(sum(row.allocated_amount for row in allocations), 100)
        self.assertEqual(invoice.docstatus, 1)

        invoice.cancel()
        payment_entry.reload()
        payment_entry.cancel()

    def test_stock_reservation_entry_lifecycle_without_stock_movement(self):
        frappe.db.set_single_value("Stock Settings", "enable_stock_reservation", 1)
        frappe.db.set_single_value("Stock Settings", "allow_negative_stock", 1)

        sales_order = make_sales_order(
            item_code="_Test Item",
            warehouse="_Test Warehouse - _TC",
            qty=1,
            rate=100,
        )
        reservations = frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": sales_order.name,
            },
            fields=["name", "docstatus", "reserved_qty"],
        )
        if reservations:
            self.assertTrue(any(row.docstatus == 1 for row in reservations))

        sales_order.flags.ch_cancellation_reason = "erpnext_integration_test"
        sales_order.cancel()
        remaining = frappe.get_all(
            "Stock Reservation Entry",
            filters={
                "voucher_type": "Sales Order",
                "voucher_no": sales_order.name,
                "docstatus": 1,
            },
            fields=["name"],
        )
        self.assertFalse(remaining)

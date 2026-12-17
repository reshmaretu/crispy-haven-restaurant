from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.site_setup import (
    CUSTOMER,
    CUSTOMER_GROUP,
    CUSTOMER_TERRITORY,
    _ensure_kiosk_customer,
    _ensure_operational_warehouse,
)


class TestKioskCustomerSetup(TestCase):
    @patch("crispy_haven.site_setup.frappe.get_doc")
    @patch("crispy_haven.site_setup.frappe.get_all")
    @patch("crispy_haven.site_setup.frappe.db.exists")
    def test_missing_kiosk_customer_is_created_from_standard_fixtures(
        self, exists, get_all, get_doc
    ):
        exists.side_effect = [True, True]
        get_all.return_value = []
        customer = Mock()
        customer.name = CUSTOMER
        get_doc.return_value = customer

        result = _ensure_kiosk_customer()

        self.assertEqual(result, CUSTOMER)
        get_doc.assert_called_once_with(
            {
                "doctype": "Customer",
                "customer_name": CUSTOMER,
                "customer_type": "Individual",
                "customer_group": CUSTOMER_GROUP,
                "territory": CUSTOMER_TERRITORY,
            }
        )
        customer.insert.assert_called_once_with(ignore_permissions=True)

    @patch("crispy_haven.site_setup.frappe.get_doc")
    @patch("crispy_haven.site_setup.frappe.get_all")
    @patch("crispy_haven.site_setup.frappe.db.exists")
    def test_existing_kiosk_customer_is_reused(self, exists, get_all, get_doc):
        exists.side_effect = [True, True]
        get_all.return_value = [
            frappe._dict(
                {
                    "name": CUSTOMER,
                    "customer_type": "Individual",
                    "customer_group": CUSTOMER_GROUP,
                    "territory": CUSTOMER_TERRITORY,
                    "disabled": 0,
                }
            )
        ]

        result = _ensure_kiosk_customer()

        self.assertEqual(result, CUSTOMER)
        get_doc.assert_not_called()

    @patch("crispy_haven.site_setup.frappe.get_doc")
    @patch("crispy_haven.site_setup.frappe.get_all")
    @patch("crispy_haven.site_setup.frappe.db.exists")
    def test_conflicting_kiosk_customer_is_rejected(self, exists, get_all, get_doc):
        exists.side_effect = [True, True]
        get_all.return_value = [
            frappe._dict(
                {
                    "name": CUSTOMER,
                    "customer_type": "Individual",
                    "customer_group": CUSTOMER_GROUP,
                    "territory": CUSTOMER_TERRITORY,
                    "disabled": 1,
                }
            )
        ]

        with self.assertRaises(frappe.ValidationError):
            _ensure_kiosk_customer()

        get_doc.assert_not_called()

    @patch("crispy_haven.site_setup.frappe.get_doc")
    @patch("crispy_haven.site_setup.frappe.get_all")
    @patch("crispy_haven.site_setup.frappe.db.exists")
    def test_customer_with_wrong_document_name_is_rejected(
        self, exists, get_all, get_doc
    ):
        exists.side_effect = [True, True]
        get_all.return_value = [
            frappe._dict(
                {
                    "name": "Different Customer ID",
                    "customer_name": CUSTOMER,
                    "customer_type": "Individual",
                    "customer_group": CUSTOMER_GROUP,
                    "territory": CUSTOMER_TERRITORY,
                    "disabled": 0,
                }
            )
        ]

        with self.assertRaises(frappe.ValidationError):
            _ensure_kiosk_customer()

        get_doc.assert_not_called()

    @patch("crispy_haven.site_setup.frappe.get_doc")
    @patch("crispy_haven.site_setup.frappe.get_all")
    @patch("crispy_haven.site_setup.frappe.db.exists")
    def test_missing_customer_fixture_fails_without_creating_customer(
        self, exists, get_all, get_doc
    ):
        exists.side_effect = [False]

        with self.assertRaises(frappe.ValidationError):
            _ensure_kiosk_customer()

        get_all.assert_not_called()
        get_doc.assert_not_called()


class TestOperationalWarehouseSetup(TestCase):
    @patch("crispy_haven.site_setup.frappe.get_doc")
    @patch("crispy_haven.site_setup.frappe.rename_doc")
    @patch("crispy_haven.site_setup.frappe.db.get_value")
    def test_existing_standard_warehouse_renames_without_permission_bypass(
        self,
        get_value,
        rename_doc,
        get_doc,
    ):
        get_value.side_effect = [
            None,
            frappe._dict(
                {
                    "name": "Main-Kitchen - CH",
                    "company": "Crispy Haven - CH",
                    "warehouse_name": "Main-Kitchen",
                    "parent_warehouse": "All Warehouses - CH",
                    "is_group": 0,
                    "disabled": 0,
                }
            ),
        ]
        warehouse = frappe._dict(
            {
                "warehouse_name": "Main-Kitchen CH",
                "parent_warehouse": "All Warehouses - CH",
            }
        )
        get_doc.return_value = warehouse

        result = _ensure_operational_warehouse("CH")

        self.assertIs(result, warehouse)
        rename_doc.assert_called_once_with(
            "Warehouse",
            "Main-Kitchen - CH",
            "Main-Kitchen CH",
            force=True,
            show_alert=False,
        )

    @patch("crispy_haven.site_setup.frappe.get_doc")
    @patch("crispy_haven.site_setup.frappe.db.get_value")
    def test_conflicting_existing_warehouse_is_rejected(self, get_value, get_doc):
        get_value.return_value = frappe._dict(
            {
                "name": "Main-Kitchen CH",
                "company": "Another Company",
                "warehouse_name": "Main-Kitchen CH",
                "parent_warehouse": "All Warehouses - CH",
                "is_group": 0,
                "disabled": 0,
            }
        )

        with self.assertRaises(frappe.ValidationError):
            _ensure_operational_warehouse("CH")

        get_doc.assert_not_called()

    @patch("crispy_haven.site_setup.frappe.get_doc")
    @patch("crispy_haven.site_setup.frappe.rename_doc")
    @patch("crispy_haven.site_setup.frappe.db.get_value")
    def test_valid_existing_operational_warehouse_is_reused(
        self,
        get_value,
        rename_doc,
        get_doc,
    ):
        get_value.return_value = frappe._dict(
            {
                "name": "Main-Kitchen CH",
                "company": "Crispy Haven - CH",
                "warehouse_name": "Main-Kitchen CH",
                "parent_warehouse": "All Warehouses - CH",
                "is_group": 0,
                "disabled": 0,
            }
        )
        warehouse = frappe._dict({"name": "Main-Kitchen CH"})
        get_doc.return_value = warehouse

        result = _ensure_operational_warehouse("CH")

        self.assertIs(result, warehouse)
        rename_doc.assert_not_called()

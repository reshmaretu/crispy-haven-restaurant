from unittest import TestCase
from unittest.mock import Mock, patch

import frappe

from crispy_haven.company_setup import configure_completed_desk_home_page


class TestCompletedDeskHomePage(TestCase):
    @patch("crispy_haven.company_setup.frappe.client_cache.delete_value")
    @patch("crispy_haven.company_setup.frappe.db", new_callable=Mock)
    @patch("crispy_haven.company_setup.frappe.is_setup_complete", return_value=True)
    def test_stale_setup_wizard_is_replaced(self, is_complete, db, delete_cache):
        db.get_value.return_value = "setup-wizard"
        db.get_default.return_value = "workspace"

        report = configure_completed_desk_home_page()

        db.set_default.assert_called_once_with("desktop:home_page", "workspace")
        delete_cache.assert_called_once_with("defaults::__default")
        self.assertEqual(report["desktop_home_page"], "workspace")
        self.assertEqual(report["action"], "replaced_stale_setup_wizard")

    @patch("crispy_haven.company_setup.frappe.client_cache.delete_value")
    @patch("crispy_haven.company_setup.frappe.db", new_callable=Mock)
    @patch("crispy_haven.company_setup.frappe.is_setup_complete", return_value=True)
    def test_intentional_valid_home_page_is_preserved(self, is_complete, db, delete_cache):
        db.get_value.return_value = "app-list"
        db.get_default.return_value = "app-list"

        report = configure_completed_desk_home_page()

        db.set_default.assert_not_called()
        delete_cache.assert_called_once_with("defaults::__default")
        self.assertEqual(report["desktop_home_page"], "app-list")
        self.assertEqual(report["action"], "preserved_explicit_choice")

    @patch("crispy_haven.company_setup.frappe.client_cache.delete_value")
    @patch("crispy_haven.company_setup.frappe.db", new_callable=Mock)
    @patch("crispy_haven.company_setup.frappe.is_setup_complete", return_value=True)
    def test_persisted_home_page_wins_over_stale_cache(
        self, is_complete, db, delete_cache
    ):
        db.get_value.return_value = "workspace"
        db.get_default.side_effect = ["setup-wizard", "workspace"]

        report = configure_completed_desk_home_page()

        self.assertEqual(report["desktop_home_page"], "workspace")
        self.assertEqual(report["effective_desktop_home_page"], "workspace")
        self.assertEqual(delete_cache.call_count, 2)

    @patch("crispy_haven.company_setup.frappe.db", new_callable=Mock)
    @patch("crispy_haven.company_setup.frappe.is_setup_complete", return_value=False)
    def test_incomplete_site_is_not_modified(self, is_complete, db):
        db.get_value.return_value = "setup-wizard"

        report = configure_completed_desk_home_page()

        db.set_default.assert_not_called()
        self.assertFalse(report["configured"])

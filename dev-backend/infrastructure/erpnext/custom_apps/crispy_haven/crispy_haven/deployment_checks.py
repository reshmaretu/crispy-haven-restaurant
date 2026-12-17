"""Deployment assertions used by the verification scripts.

These checks read the real records on the site and report what they find. They are
written so that a passing result is evidence about the *state* of the site, not
merely about a script having exited successfully.
"""

import frappe
from frappe import _
from frappe.utils.scheduler import is_scheduler_inactive

from crispy_haven.company_setup import (
	COMPANY,
	COMPANY_ABBR,
	COUNTRY,
	CURRENCY,
)
from crispy_haven.site_setup import (
	CUSTOMER,
	CUSTOMER_GROUP,
	CUSTOMER_TERRITORY,
	OPERATIONAL_WAREHOUSE,
	STRUCTURAL_WAREHOUSE,
	TRANSIT_WAREHOUSE,
)


def assert_operational_deployment():
	"""Assert that the operational site is fully provisioned.

	Checks the Company, Global Defaults, warehouses, kiosk customer, service
	identity and seeded catalog. Raises with every problem found, so a failure
	names all outstanding issues rather than only the first.
	"""
	problems = []
	report = {}

	# --- Scheduler -------------------------------------------------------
	scheduler_active = not is_scheduler_inactive(verbose=False)
	report["scheduler_active"] = scheduler_active
	if not scheduler_active:
		problems.append(_("the Frappe scheduler is disabled or inactive for this site."))

	# --- Company ---------------------------------------------------------
	companies = frappe.get_all("Company", filters={"name": COMPANY}, fields=["name"])
	report["company_count"] = len(companies)
	if len(companies) != 1:
		problems.append(
			_("expected exactly one Company named {0}, found {1}.").format(COMPANY, len(companies))
		)

	company = frappe.db.get_value(
		"Company",
		COMPANY,
		["name", "abbr", "default_currency", "country"],
		as_dict=True,
	) or {}
	report["company"] = {
		"abbr": company.get("abbr"),
		"default_currency": company.get("default_currency"),
		"country": company.get("country"),
	}
	if company:
		if company.get("abbr") != COMPANY_ABBR:
			problems.append(_("the Company abbreviation is not {0}.").format(COMPANY_ABBR))
		if company.get("default_currency") != CURRENCY:
			problems.append(_("the Company default currency is not {0}.").format(CURRENCY))
		if company.get("country") != COUNTRY:
			problems.append(_("the Company country is not {0}.").format(COUNTRY))

	# --- Global defaults -------------------------------------------------
	defaults = {
		"default_company": frappe.db.get_single_value("Global Defaults", "default_company"),
		"default_currency": frappe.db.get_single_value("Global Defaults", "default_currency"),
		"country": frappe.db.get_single_value("Global Defaults", "country"),
	}
	report["global_defaults"] = defaults
	if defaults["default_company"] != COMPANY:
		problems.append(_("Global Defaults.default_company is not {0}.").format(COMPANY))
	if defaults["default_currency"] != CURRENCY:
		problems.append(_("Global Defaults.default_currency is not {0}.").format(CURRENCY))
	if defaults["country"] != COUNTRY:
		problems.append(_("Global Defaults.country is not {0}.").format(COUNTRY))

	# --- Warehouses ------------------------------------------------------
	warehouses = {}
	for name in (STRUCTURAL_WAREHOUSE, OPERATIONAL_WAREHOUSE, TRANSIT_WAREHOUSE):
		warehouses[name] = frappe.db.get_value(
			"Warehouse",
			name,
			["name", "company", "is_group", "disabled", "warehouse_type"],
			as_dict=True,
		)
	report["warehouses"] = {
		name: ({"exists": False} if not row else {
			"exists": True,
			"company": row.company,
			"is_group": bool(row.is_group),
			"disabled": bool(row.disabled),
			"warehouse_type": row.warehouse_type,
		})
		for name, row in warehouses.items()
	}

	structural = warehouses.get(STRUCTURAL_WAREHOUSE)
	if not structural:
		problems.append(_("the structural warehouse {0} does not exist.").format(STRUCTURAL_WAREHOUSE))
	elif structural.company != COMPANY or not structural.is_group or structural.disabled:
		problems.append(_("the structural warehouse {0} is not an enabled group.").format(STRUCTURAL_WAREHOUSE))

	operational = warehouses.get(OPERATIONAL_WAREHOUSE)
	if not operational:
		problems.append(_("the operational warehouse {0} does not exist.").format(OPERATIONAL_WAREHOUSE))
	elif (
		operational.company != COMPANY
		or operational.is_group
		or operational.disabled
	):
		problems.append(_("the operational warehouse {0} is not enabled and usable.").format(OPERATIONAL_WAREHOUSE))

	# ERPNext v16 stores the default warehouse on the Company doctype.
	# Stock Settings has no default_warehouse field in this version.
	default_warehouse = frappe.db.get_value("Company", COMPANY, "default_warehouse")
	report["default_warehouse"] = default_warehouse
	if default_warehouse != OPERATIONAL_WAREHOUSE:
		problems.append(
			_("Company.default_warehouse is {0!r}, expected {1!r}.").format(
				default_warehouse, OPERATIONAL_WAREHOUSE
			)
		)

	# --- Walk-in Kiosk customer -----------------------------------------
	customers = frappe.get_all(
		"Customer",
		filters={"customer_name": CUSTOMER},
		fields=["name", "customer_type", "customer_group", "territory", "disabled"],
	)
	report["kiosk_customer"] = [
		{
			"name": customer.name,
			"customer_type": customer.customer_type,
			"customer_group": customer.customer_group,
			"territory": customer.territory,
			"disabled": bool(customer.disabled),
		}
		for customer in customers
	]
	if len(customers) != 1:
		problems.append(
			_("expected exactly one Customer named {0}, found {1}.").format(
				CUSTOMER, len(customers)
			)
		)
	elif (
		customers[0].name != CUSTOMER
		or customers[0].customer_type != "Individual"
		or customers[0].customer_group != CUSTOMER_GROUP
		or customers[0].territory != CUSTOMER_TERRITORY
		or customers[0].disabled
	):
		problems.append(
			_("the kiosk Customer {0} is disabled or has unexpected setup values.").format(
				CUSTOMER
			)
		)

	# --- Seeded catalog --------------------------------------------------
	# The operational seed is idempotent, so these counts must not grow on a rerun.
	item_count = frappe.db.count("Item", filters={"is_stock_item": 1})
	price_count = frappe.db.count("Item Price", filters={"price_list": "Standard Selling"})
	item_group_count = frappe.db.count("Item Group")
	report["catalog"] = {
		"stock_items": item_count,
		"selling_price_records": price_count,
		"item_groups": item_group_count,
	}
	if item_count == 0:
		problems.append(_("the operational catalog has not been seeded."))

	# --- Roles and permissions ------------------------------------------
	service_role_count = frappe.db.count("Role", filters={"role_name": "Crispy Haven Adapter Service"})
	cashier_role_count = frappe.db.count("Role", filters={"role_name": "Cashier"})
	kitchen_role_count = frappe.db.count("Role", filters={"role_name": "Kitchen Staff"})
	service_user_count = frappe.db.count("User", filters={"name": "shared-live-adapter@example.test"})
	report["identities"] = {
		"service_role": service_role_count,
		"cashier_role": cashier_role_count,
		"kitchen_staff_role": kitchen_role_count,
		"service_user": service_user_count,
	}
	for label, count in (
		("Crispy Haven Adapter Service", service_role_count),
		("Cashier", cashier_role_count),
		("Kitchen Staff", kitchen_role_count),
	):
		if count != 1:
			problems.append(_("expected exactly one {0} role, found {1}.").format(label, count))
	if service_user_count != 1:
		problems.append(
			_("expected exactly one Adapter service identity, found {0}.").format(service_user_count)
		)

	report["problems"] = problems
	if problems:
		frappe.throw(
			_("The operational deployment is incomplete: {0}").format("; ".join(problems)),
			frappe.ValidationError,
		)

	print(frappe.as_json(report, indent=2))
	return report


def assert_no_duplicate_operational_records():
	"""Assert that a deployment rerun did not create duplicates.

	Acceptance criterion 5: a second deployment must leave exactly one Company, one
	service identity, and no duplicated operational master data.
	"""
	problems = []
	report = {}

	report["companies_named"] = frappe.db.count("Company", filters={"name": COMPANY})
	report["companies_with_abbr"] = frappe.db.count("Company", filters={"abbr": COMPANY_ABBR})
	report["service_users"] = frappe.db.count("User", filters={"name": "shared-live-adapter@example.test"})
	report["service_role_rows"] = frappe.db.count(
		"Role", filters={"role_name": "Crispy Haven Adapter Service"}
	)
	report["price_lists"] = {
		name: frappe.db.count("Price List", filters={"price_list_name": name})
		for name in ("Standard Buying", "Standard Selling")
	}
	report["item_group_all"] = frappe.db.count("Item Group", filters={"item_group_name": "All Item Groups"})
	report["stock_entry_type_material_receipt"] = frappe.db.count(
		"Stock Entry Type", filters={"name": "Material Receipt"}
	)

	# Custom DocPerm rows are keyed by (parent doctype, role, permlevel); a duplicate
	# means the role was granted twice.
	report["duplicate_doc_perms"] = frappe.db.sql(
		"""
		SELECT `parent`, `role`, COUNT(*) AS total
		FROM `tabCustom DocPerm`
		WHERE `role` IN ('Crispy Haven Adapter Service', 'Cashier', 'Kitchen Staff')
		GROUP BY `parent`, `role`, `permlevel`
		HAVING COUNT(*) > 1
		"""
	)

	if report["companies_named"] != 1:
		problems.append(
			_("expected exactly one Company named {0}, found {1}.").format(
				COMPANY, report["companies_named"]
			)
		)
	if report["companies_with_abbr"] != 1:
		problems.append(
			_("expected exactly one Company with abbreviation {0}, found {1}.").format(
				COMPANY_ABBR, report["companies_with_abbr"]
			)
		)
	if report["service_users"] != 1:
		problems.append(
			_("expected exactly one Adapter service identity, found {0}.").format(
				report["service_users"]
			)
		)
	if report["service_role_rows"] != 1:
		problems.append(
			_("expected exactly one service role, found {0}.").format(report["service_role_rows"])
		)
	for name, count in report["price_lists"].items():
		if count != 1:
			problems.append(_("expected exactly one Price List {0}, found {1}.").format(name, count))
	if report["item_group_all"] != 1:
		problems.append(
			_("expected exactly one 'All Item Groups' item group, found {0}.").format(
				report["item_group_all"]
			)
		)
	if report["stock_entry_type_material_receipt"] != 1:
		problems.append(
			_("expected exactly one 'Material Receipt' stock entry type, found {0}.").format(
				report["stock_entry_type_material_receipt"]
			)
		)
	if report["duplicate_doc_perms"]:
		problems.append(
			_("duplicate permission rows exist for: {0}").format(
				", ".join(f"{row[0]}/{row[1]}" for row in report["duplicate_doc_perms"])
			)
		)

	report["problems"] = problems
	if problems:
		frappe.throw(
			_("A deployment rerun created duplicate records: {0}").format("; ".join(problems)),
			frappe.ValidationError,
		)

	print(frappe.as_json(report, indent=2))
	return report

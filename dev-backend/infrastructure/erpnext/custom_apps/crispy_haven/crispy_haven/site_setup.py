import re
from datetime import datetime, timezone

import frappe
from frappe import _
from frappe.utils import get_system_timezone


COMPANY = "Crispy Haven - CH"
OPERATIONAL_WAREHOUSE = "Main-Kitchen CH"
STRUCTURAL_WAREHOUSE = "All Warehouses - CH"
TRANSIT_WAREHOUSE = "Goods In Transit - CH"
CUSTOMER = "Walk-in Kiosk Customer"
CUSTOMER_GROUP = "Individual"
CUSTOMER_TERRITORY = "Rest Of The World"
TIMEZONE = "UTC"
DISABLE_IF_UNUSED = (
    "Stores - CH",
    "Work In Progress - CH",
    "Finished Goods - CH",
)


def configure_operational_site():
    company = frappe.db.get_value(
        "Company",
        COMPANY,
        ["name", "abbr"],
        as_dict=True,
    )
    if not company:
        frappe.throw(_("Required company {0} does not exist.").format(COMPANY))

    root = frappe.db.get_value(
        "Warehouse",
        STRUCTURAL_WAREHOUSE,
        ["company", "is_group", "disabled"],
        as_dict=True,
    )
    if not root or root.company != COMPANY or not root.is_group or root.disabled:
        frappe.throw(_("The required enabled structural warehouse group is missing or invalid."))

    operational = _ensure_operational_warehouse(company.abbr)
    if (
        operational.company != COMPANY
        or operational.warehouse_name != OPERATIONAL_WAREHOUSE
        or operational.parent_warehouse != STRUCTURAL_WAREHOUSE
        or operational.is_group
        or operational.disabled
    ):
        frappe.throw(_("The operational warehouse is not enabled and usable for Crispy Haven."))

    for warehouse_name in DISABLE_IF_UNUSED:
        warehouse = frappe.db.get_value(
            "Warehouse",
            warehouse_name,
            ["name", "company", "is_group", "disabled"],
            as_dict=True,
        )
        if not warehouse:
            continue
        if warehouse.company != COMPANY or warehouse.is_group:
            frappe.throw(_("Refusing to disable unexpected warehouse {0}.").format(warehouse_name))
        if _warehouse_references(warehouse_name):
            frappe.throw(
                _("Refusing to disable {0}; ERPNext records still reference it.").format(
                    warehouse_name
                )
            )
        if not warehouse.disabled:
            frappe.db.set_value("Warehouse", warehouse_name, "disabled", 1)

    transit = frappe.db.get_value(
        "Warehouse",
        TRANSIT_WAREHOUSE,
        ["company", "warehouse_type", "is_group"],
        as_dict=True,
    )
    if transit and (
        transit.company != COMPANY or transit.warehouse_type != "Transit" or transit.is_group
    ):
        frappe.throw(_("Refusing to alter the ERPNext transit warehouse."))

    kiosk_customer = _ensure_kiosk_customer()

    # ERPNext v16 keeps the default warehouse on the Company doctype.
    # Stock Settings has no default_warehouse field in this version, so
    # writing it there is silently ineffective.
    frappe.db.set_value("Company", COMPANY, "default_warehouse", OPERATIONAL_WAREHOUSE)
    frappe.db.set_single_value("System Settings", "time_zone", TIMEZONE)
    frappe.clear_cache()

    if get_system_timezone() != TIMEZONE:
        frappe.throw(_("Frappe did not apply the required site timezone."))

    now_utc = datetime.now(timezone.utc)
    return {
        "company": COMPANY,
        "warehouse": OPERATIONAL_WAREHOUSE,
        "kiosk_customer": kiosk_customer,
        "preserved_structural_warehouse": STRUCTURAL_WAREHOUSE,
        "preserved_transit_warehouse": TRANSIT_WAREHOUSE if transit else None,
        "disabled_unused_warehouses": list(DISABLE_IF_UNUSED),
        "timezone": get_system_timezone(),
        "now_utc": now_utc.isoformat(),
    }


def _ensure_kiosk_customer():
    for doctype, name in (
        ("Customer Group", CUSTOMER_GROUP),
        ("Territory", CUSTOMER_TERRITORY),
    ):
        if not frappe.db.exists(doctype, name):
            frappe.throw(_("Required {0} {1} is not configured.").format(doctype, name))

    customers = frappe.get_all(
        "Customer",
        filters={"customer_name": CUSTOMER},
        fields=["name", "customer_type", "customer_group", "territory", "disabled"],
    )
    if len(customers) > 1:
        frappe.throw(_("More than one customer is configured as {0}.").format(CUSTOMER))

    if customers:
        customer = customers[0]
        if (
            customer.name != CUSTOMER
            or customer.customer_type != "Individual"
            or customer.customer_group != CUSTOMER_GROUP
            or customer.territory != CUSTOMER_TERRITORY
            or customer.disabled
        ):
            frappe.throw(
                _("The existing kiosk customer {0} conflicts with the approved setup.").format(
                    CUSTOMER
                )
            )
        return customer.name

    customer = frappe.get_doc(
        {
            "doctype": "Customer",
            "customer_name": CUSTOMER,
            "customer_type": "Individual",
            "customer_group": CUSTOMER_GROUP,
            "territory": CUSTOMER_TERRITORY,
        }
    )
    customer.insert(ignore_permissions=True)
    if customer.name != CUSTOMER:
        frappe.throw(_("The kiosk customer was created with an unexpected name."))
    return customer.name


def _ensure_operational_warehouse(company_abbr):
    existing = frappe.db.get_value(
        "Warehouse",
        OPERATIONAL_WAREHOUSE,
        ["name", "company", "warehouse_name", "parent_warehouse", "is_group", "disabled"],
        as_dict=True,
    )
    if existing:
        if (
            existing.company != COMPANY
            or existing.warehouse_name != OPERATIONAL_WAREHOUSE
            or existing.parent_warehouse != STRUCTURAL_WAREHOUSE
            or existing.is_group
            or existing.disabled
        ):
            frappe.throw(
                _("The existing operational warehouse {0} conflicts with the approved setup.").format(
                    OPERATIONAL_WAREHOUSE
                )
            )
        return frappe.get_doc("Warehouse", OPERATIONAL_WAREHOUSE)

    warehouse_name = "Main-Kitchen"
    suffix = " - " + company_abbr
    standard_name = warehouse_name + suffix

    standard = frappe.db.get_value(
        "Warehouse",
        standard_name,
        ["name", "company", "warehouse_name", "parent_warehouse", "is_group", "disabled"],
        as_dict=True,
    )
    if standard:
        if (
            standard.company != COMPANY
            or standard.warehouse_name != warehouse_name
            or standard.parent_warehouse != STRUCTURAL_WAREHOUSE
            or standard.is_group
            or standard.disabled
        ):
            frappe.throw(
                _("The existing warehouse {0} conflicts with the approved operational setup.").format(
                    standard_name
                )
            )
        created_name = standard_name
    else:
        if not re.fullmatch(r"[A-Za-z0-9 -]+", warehouse_name):
            frappe.throw(_("The operational warehouse name contains unsupported characters."))
        warehouse = frappe.get_doc(
            {
                "doctype": "Warehouse",
                "warehouse_name": warehouse_name,
                "company": COMPANY,
                "parent_warehouse": STRUCTURAL_WAREHOUSE,
                "is_group": 0,
            }
        )
        warehouse.insert(ignore_permissions=True)
        created_name = warehouse.name

    if created_name != OPERATIONAL_WAREHOUSE:
        frappe.rename_doc(
            "Warehouse",
            created_name,
            OPERATIONAL_WAREHOUSE,
            force=True,
            show_alert=False,
        )

    warehouse = frappe.get_doc("Warehouse", OPERATIONAL_WAREHOUSE)
    if warehouse.warehouse_name != OPERATIONAL_WAREHOUSE:
        warehouse.warehouse_name = OPERATIONAL_WAREHOUSE
        warehouse.save(ignore_permissions=True)
    if warehouse.parent_warehouse != STRUCTURAL_WAREHOUSE:
        frappe.throw(_("The operational warehouse must be directly under the structural group."))
    return warehouse


def _warehouse_references(warehouse_name):
    fields = frappe.get_all(
        "DocField",
        filters={"fieldtype": "Link", "options": "Warehouse"},
        fields=["parent", "fieldname"],
    )
    fields.extend(
        frappe.get_all(
            "Custom Field",
            filters={"fieldtype": "Link", "options": "Warehouse"},
            fields=["dt as parent", "fieldname"],
        )
    )
    found = []
    for field in fields:
        doctype = field.parent
        fieldname = field.fieldname
        if not re.fullmatch(r"[A-Za-z0-9 _-]+", doctype or ""):
            continue
        if not re.fullmatch(r"[A-Za-z0-9_]+", fieldname or ""):
            continue
        meta = frappe.get_meta(doctype)
        if meta.issingle:
            value = frappe.db.get_single_value(doctype, fieldname)
            if value == warehouse_name:
                found.append(f"{doctype}.{fieldname}")
            continue
        table = "tab" + doctype
        if not frappe.db.table_exists(table) or not frappe.db.has_column(table, fieldname):
            continue
        count = frappe.db.sql(
            f"SELECT COUNT(*) FROM `{table}` WHERE `{fieldname}` = %s",
            warehouse_name,
        )[0][0]
        if count:
            found.append(f"{doctype}.{fieldname} ({count})")

    defaults = frappe.get_all(
        "DefaultValue",
        filters={"defvalue": warehouse_name},
        fields=["parent", "defkey"],
    )
    found.extend(f"DefaultValue.{row.parent}.{row.defkey}" for row in defaults)
    return found

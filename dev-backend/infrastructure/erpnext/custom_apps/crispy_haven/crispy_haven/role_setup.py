import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

ROLE_DESCRIPTION_FIELD = "custom_ch_role_description"

ROLE_DESCRIPTIONS = {
    "Walk-in Customer": (
        "Customer-facing Kiosk identity only. No administrative, accounting, stock-management, "
        "or internal operational access."
    ),
    "Administrator": (
        "Crispy Haven administrative configuration and oversight. Uses the existing standard "
        "Frappe Administrator role and is distinct from the built-in Administrator user account."
    ),
    "Cashier": (
        "Authorized cashier application operations: create, modify, and void orders; coordinate "
        "payment; complete orders after kitchen preparation."
    ),
    "Kitchen Staff": (
        "View assigned kitchen orders, update item checklists, and prepare orders. READY is "
        "conditional on every item checklist being complete; final order completion is not allowed."
    ),
    "Crispy Haven Application Admin": (
        "Dedicated Crispy Haven application oversight role. Does not grant ERPNext System Manager "
        "or built-in Administrator privileges; access is limited to the protected application admin API."
    ),
}

CUSTOM_ROLE_NAMES = ("Walk-in Customer", "Cashier", "Kitchen Staff", "Crispy Haven Application Admin")

ROLE_DESCRIPTION_CUSTOM_FIELD = {
    "fieldname": ROLE_DESCRIPTION_FIELD,
    "label": "Crispy Haven Role Description",
    "fieldtype": "Small Text",
    "insert_after": "role_name",
    "read_only": 1,
}


def ensure_roles():
    create_custom_fields({"Role": [ROLE_DESCRIPTION_CUSTOM_FIELD]}, update=True)

    _ensure_standard_administrator_role()
    for role_name in CUSTOM_ROLE_NAMES:
        _ensure_custom_role(role_name)
    _ensure_operational_permissions()


def _ensure_operational_permissions():
    for role, doctype, grants in (
        ("Cashier", "Account", {"read": 1}),
        ("Cashier", "Company", {"read": 1}),
        ("Cashier", "Customer", {"read": 1}),
        ("Cashier", "Item", {"read": 1}),
        ("Cashier", "Sales Order", {"read": 1}),
        ("Cashier", "Sales Invoice", {"read": 1, "create": 1}),
        ("Cashier", "Payment Entry", {"create": 1}),
        ("Kitchen Staff", "Account", {"read": 1}),
        ("Kitchen Staff", "Company", {"read": 1}),
        ("Kitchen Staff", "Customer", {"read": 1}),
        ("Kitchen Staff", "Sales Invoice", {"read": 1, "if_owner": 1}),
        ("Kitchen Staff", "Item", {"read": 1}),
    ):
        filters = {"parent": doctype, "role": role, "permlevel": 0}
        permission = frappe.db.get_value(
            "Custom DocPerm",
            filters,
            ["name", *grants],
            as_dict=True,
        )
        if permission:
            for ptype, granted in grants.items():
                if granted and not permission.get(ptype):
                    frappe.db.set_value(
                        "Custom DocPerm",
                        permission["name"],
                        ptype,
                        granted,
                        update_modified=False,
                    )
            continue

        values = {"read": 0, "write": 0, "create": 0, "submit": 0, "cancel": 0, "delete": 0, **grants}
        frappe.get_doc({
            "doctype": "Custom DocPerm",
            "parent": doctype,
            "parenttype": "DocType",
            "parentfield": "permissions",
            "role": role,
            "permlevel": 0,
            **values,
        }).insert(ignore_permissions=True)

    for role, doctype, permissions in (
        ("Cashier", "Sales Order", ("write", "create", "submit", "cancel", "delete")),
        ("Kitchen Staff", "Sales Invoice", ("write", "create", "submit", "cancel", "delete")),
        ("Kitchen Staff", "Payment Entry", ("read", "write", "create", "submit", "cancel", "delete")),
    ):
        permission = frappe.db.get_value(
            "Custom DocPerm",
            {"parent": doctype, "role": role, "permlevel": 0},
            ["name", *permissions],
            as_dict=True,
        )
        if permission:
            for ptype in permissions:
                if permission.get(ptype):
                    frappe.db.set_value(
                        "Custom DocPerm",
                        permission["name"],
                        ptype,
                        0,
                        update_modified=False,
                    )

    cashier_invoice_permission = frappe.db.get_value(
        "Custom DocPerm",
        {"parent": "Sales Invoice", "role": "Cashier", "permlevel": 0},
        ["name", "write", "submit", "cancel", "delete"],
        as_dict=True,
    )
    if cashier_invoice_permission:
        for ptype in ("write", "submit", "cancel", "delete"):
            if cashier_invoice_permission.get(ptype):
                frappe.db.set_value(
                    "Custom DocPerm",
                    cashier_invoice_permission["name"],
                    ptype,
                    0,
                    update_modified=False,
                )


def _ensure_standard_administrator_role():
    role = _get_role("Administrator")
    if not role:
        frappe.throw(
            "The standard Frappe Role 'Administrator' is missing; crispy_haven will not create a replacement.",
            frappe.ValidationError,
        )
    if role.is_custom:
        frappe.throw(
            "The Frappe Role 'Administrator' is not standard; crispy_haven will not adopt or replace it.",
            frappe.ValidationError,
        )

    description = ROLE_DESCRIPTIONS["Administrator"]
    if role.get(ROLE_DESCRIPTION_FIELD) != description:
        frappe.db.set_value(
            "Role",
            role.name,
            ROLE_DESCRIPTION_FIELD,
            description,
            update_modified=False,
        )


def _ensure_custom_role(role_name):
    role = _get_role(role_name)
    if role and not role.is_custom:
        frappe.throw(
            f"The role {role_name!r} already exists as a standard Frappe role; "
            "crispy_haven will not modify standard roles.",
            frappe.ValidationError,
        )

    description = ROLE_DESCRIPTIONS[role_name]
    if not role:
        frappe.get_doc(
            {
                "doctype": "Role",
                "role_name": role_name,
                "is_custom": 1,
                "desk_access": 0,
                ROLE_DESCRIPTION_FIELD: description,
            }
        ).insert(ignore_permissions=True)
        return

    document = frappe.get_doc("Role", role.name)
    changed = False
    for fieldname, value in (
        ("desk_access", 0),
        (ROLE_DESCRIPTION_FIELD, description),
    ):
        if document.get(fieldname) != value:
            document.set(fieldname, value)
            changed = True
    if changed:
        document.save(ignore_permissions=True)


def _get_role(role_name):
    roles = frappe.get_all(
        "Role",
        filters={"role_name": role_name},
        fields=[
            "name",
            "role_name",
            "is_custom",
            "desk_access",
            "disabled",
            ROLE_DESCRIPTION_FIELD,
        ],
        limit_page_length=2,
    )
    if len(roles) > 1:
        frappe.throw(
            f"Multiple Frappe Role records have role_name {role_name!r}.",
            frappe.ValidationError,
        )
    return roles[0] if roles else None

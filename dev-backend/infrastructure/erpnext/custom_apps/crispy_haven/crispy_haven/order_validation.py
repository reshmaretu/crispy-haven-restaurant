import frappe
from frappe import _

CHECKLIST_INCOMPLETE_MESSAGE = "Cannot mark order READY. Complete all item checklists first."


def validate_restaurant_order(doc, method=None):
    previous = doc.get_doc_before_save()
    if previous:
        if (
            previous.get("custom_ch_restaurant_status") != doc.get("custom_ch_restaurant_status")
            and not doc.flags.get("ch_status_transition")
        ):
            frappe.throw(_("Crispy Haven order status can only change through its workflow API."))

        if doc.docstatus == 1 and _items_changed(previous, doc):
            if not doc.flags.get("ch_order_modification"):
                frappe.throw(_("Submitted order items can only be changed through the cashier workflow."))
            if doc.get("custom_ch_restaurant_status") not in ("Awaiting Payment", "Awaiting Kitchen"):
                frappe.throw(_("An order cannot be modified after Kitchen acceptance."))
            if doc.get("custom_ch_sales_invoice") or doc.get("custom_ch_kitchen_accepted_at"):
                frappe.throw(_("An order cannot be modified after Kitchen acceptance or invoicing."))

    if doc.get("custom_ch_restaurant_status") != "Ready":
        return

    items = doc.get("items") or []
    if not doc.name or not items:
        frappe.throw(_("An order cannot become READY without completed item checklists."))

    required_checklists = frappe.get_all(
        "Kitchen Checklist Item",
        filters={"sales_order": doc.name, "is_required": 1},
        fields=["sales_order_item", "is_complete"],
    )
    checklists_by_item = {}
    for checklist in required_checklists:
        checklists_by_item.setdefault(checklist.sales_order_item, []).append(checklist)

    incomplete_items = []
    for item in items:
        item_checklists = checklists_by_item.get(item.name, [])
        if not item_checklists or any(not checklist.is_complete for checklist in item_checklists):
            incomplete_items.append(item.item_name or item.item_code or item.name)

    if incomplete_items:
        frappe.throw(_(CHECKLIST_INCOMPLETE_MESSAGE))


def validate_order_cancellation(doc, method=None):
    if not doc.flags.get("ch_cancellation_reason"):
        frappe.throw(_("Sales Orders must be voided, rejected, or expired through the Crispy Haven workflow."))


def validate_kitchen_stock_entry(doc, method=None):
    if not doc.get("custom_ch_sales_order"):
        return

    if doc.purpose != "Material Issue":
        frappe.throw(_("A Crispy Haven order may only link to a Material Issue Stock Entry."))

    sales_order = frappe.get_doc("Sales Order", doc.custom_ch_sales_order)
    if sales_order.docstatus != 1 or sales_order.get("custom_ch_restaurant_status") != "Awaiting Kitchen":
        frappe.throw(_("Kitchen stock can only be issued for an eligible, submitted order."))

    existing = frappe.db.exists(
        "Stock Entry",
        {
            "custom_ch_sales_order": sales_order.name,
            "docstatus": 1,
            "name": ["!=", doc.name],
        },
    )
    if existing:
        frappe.throw(_("This order already has a submitted Kitchen Material Issue."))


def validate_kitchen_stock_entry_cancellation(doc, method=None):
    sales_order_name = doc.get("custom_ch_sales_order")
    if not sales_order_name:
        return

    sales_order = frappe.db.get_value(
        "Sales Order",
        sales_order_name,
        ["custom_ch_restaurant_status"],
        as_dict=True,
    )
    if sales_order and sales_order.custom_ch_restaurant_status in (
        "Preparing",
        "Ready",
        "Completed",
    ):
        frappe.throw(_("A Kitchen Material Issue cannot be cancelled after Kitchen acceptance."))


def _items_changed(previous, current):
    fields = ("item_code", "qty", "rate", "warehouse")
    before = [
        tuple(row.get(field) for field in fields)
        for row in previous.get("items") or []
    ]
    after = [
        tuple(row.get(field) for field in fields)
        for row in current.get("items") or []
    ]
    return before != after

import csv
import json
import os
import re

import frappe
from frappe.utils import flt, getdate, nowdate
from frappe.utils.file_manager import save_file


WAREHOUSE = "Main-Kitchen CH"
COMPANY = "Crispy Haven - CH"
PRICE_LIST = "Standard Selling"
LOW_STOCK_ITEM = "2pc-crispy-chicken-rice"
LOW_STOCK_QTY = 3
NO_STOCK_ITEM = "choco-float"
DEFAULT_STOCK_QTY = 25
ITEM_GROUP_PARENT = "All Item Groups"


def seed_shared_live_catalog(
    catalog_path="/tmp/product-catalog.csv",
    images_dir="/tmp/item-images",
):
    if not frappe.db.exists("Warehouse", WAREHOUSE):
        frappe.throw(f"Shared live warehouse {WAREHOUSE!r} does not exist.")

    rows = []
    current_group = None
    current_group_slug = ""
    with open(catalog_path, newline="", encoding="utf-8-sig") as catalog:
        reader = csv.DictReader(catalog)
        for row in reader:
            item_code = str(row.get("ITEM ID") or "").strip()
            item_name = str(row.get("ITEMS") or "").strip()
            if not item_code:
                if item_name:
                    # Category header rows look like
                    # "BURGERS - burgers- use first time's image as category image".
                    parts = item_name.split(" - ", 1)
                    current_group = parts[0].strip()
                    current_group_slug = (
                        parts[1].split("- ", 1)[0].strip().lower()
                        if len(parts) > 1
                        else ""
                    )
                continue
            price_text = str(row.get("PRICE") or "").strip()
            price = flt(re.sub(r"[^\d.]", "", price_text))
            if not current_group or price <= 0:
                frappe.throw(f"Invalid catalog row for {item_code!r}.")
            rows.append(
                {
                    "item_code": item_code,
                    "item_name": item_name,
                    "item_group": current_group,
                    "item_group_slug": current_group_slug,
                    "price": price,
                    "description": str(row.get("DESCRIPTION") or "").strip(),
                    "image": _normalize_image_name(
                        str(row.get("ITEM IMAGE") or "").strip()
                    ),
                }
            )

    if not rows:
        frappe.throw("The shared live catalog has no item rows.")

    group_images = {}
    for row in rows:
        if row["item_group"] not in group_images:
            _ensure_item_group(row["item_group"])
            group_images[row["item_group"]] = None

    updated = []
    created = []
    price_updated = []
    images_attached = []
    images_missing = []
    for row in rows:
        code = row["item_code"]
        values = {
            "item_name": row["item_name"],
            "item_group": row["item_group"],
            "description": row["description"],
            "standard_rate": row["price"],
            "is_stock_item": 1,
            "is_sales_item": 1,
            "stock_uom": "Nos",
            "disabled": 0,
        }
        if frappe.db.exists("Item", code):
            frappe.db.set_value("Item", code, values, update_modified=False)
            updated.append(code)
        else:
            frappe.get_doc(
                {
                    "doctype": "Item",
                    "item_code": code,
                    **values,
                }
            ).insert(ignore_permissions=True)
            created.append(code)

        image_url = _attach_item_image(
            code, images_dir, row["item_group_slug"], row["image"]
        )
        if image_url:
            frappe.db.set_value("Item", code, "image", image_url, update_modified=False)
            images_attached.append(code)
            if group_images[row["item_group"]] is None:
                group_images[row["item_group"]] = image_url
        elif row["image"]:
            images_missing.append({"item_code": code, "image": row["image"]})

        existing_price = frappe.db.get_value(
            "Item Price",
            {"item_code": code, "price_list": PRICE_LIST},
            "name",
        )
        price_values = {
            "price_list_rate": row["price"],
            "selling": 1,
            "currency": "PHP",
            "uom": "Nos",
        }
        if existing_price:
            frappe.db.set_value(
                "Item Price",
                existing_price,
                price_values,
                update_modified=False,
            )
        else:
            frappe.get_doc(
                {
                    "doctype": "Item Price",
                    "item_code": code,
                    "price_list": PRICE_LIST,
                    "valid_from": nowdate(),
                    **price_values,
                }
            ).insert(ignore_permissions=True)
        price_updated.append(code)

    for group, image_url in group_images.items():
        if image_url and not frappe.db.get_value("Item Group", group, "image"):
            frappe.db.set_value(
                "Item Group", group, "image", image_url, update_modified=False
            )

    if not frappe.db.exists("Stock Entry Type", "Material Receipt"):
        frappe.get_doc(
            {
                "doctype": "Stock Entry Type",
                "__newname": "Material Receipt",
                "purpose": "Material Receipt",
                "is_standard": 1,
            }
        ).insert(ignore_permissions=True)

    fiscal_year = _current_fiscal_year()
    if not frappe.db.exists("Fiscal Year", fiscal_year):
        frappe.get_doc(
            {
                "doctype": "Fiscal Year",
                "year": fiscal_year,
                "year_start_date": f"{fiscal_year}-01-01",
                "year_end_date": f"{fiscal_year}-12-31",
                "companies": [{"company": COMPANY}],
            }
        ).insert(ignore_permissions=True)

    receipts = []
    target_by_item = {}
    for row in rows:
        code = row["item_code"]
        target = (
            LOW_STOCK_QTY
            if code == LOW_STOCK_ITEM
            else 0
            if code == NO_STOCK_ITEM
            else DEFAULT_STOCK_QTY
        )
        target_by_item[code] = target
        actual = flt(
            frappe.db.get_value(
                "Bin",
                {"item_code": code, "warehouse": WAREHOUSE},
                "actual_qty",
            )
            or 0
        )
        if target > actual:
            receipts.append(
                {
                    "item_code": code,
                    "qty": target - actual,
                    "t_warehouse": WAREHOUSE,
                    "basic_rate": 1,
                }
            )

    if receipts:
        entry = frappe.get_doc(
            {
                "doctype": "Stock Entry",
                "stock_entry_type": "Material Receipt",
                "company": COMPANY,
                "items": receipts,
            }
        )
        entry.insert(ignore_permissions=True)
        entry.submit()

    frappe.db.commit()

    report = {
        "catalog_path": catalog_path,
        "images_dir": images_dir,
        "catalog_items": len(rows),
        "item_groups": sorted(group_images),
        "created_items": created,
        "updated_items": updated,
        "price_records_updated": price_updated,
        "images_attached": images_attached,
        "images_missing": images_missing,
        "stock_receipt_items": [row["item_code"] for row in receipts],
        "stock_targets": target_by_item,
        "low_stock_item": LOW_STOCK_ITEM,
        "low_stock_qty": LOW_STOCK_QTY,
        "no_stock_item": NO_STOCK_ITEM,
    }
    print(frappe.as_json(report, indent=2))
    return report


def _current_fiscal_year():
    """The current calendar fiscal year.

    Crispy Haven operates on a Philippine calendar fiscal year. The company
    provisioning step creates the same fiscal year, so a hardcoded value would make
    the stock receipt fail from 1 January of the following year.
    """
    return getdate(nowdate()).year


def _normalize_image_name(raw):
    # The catalog occasionally stores "name,ext" (e.g. "chicken-tenders,jpg").
    return re.sub(r",(?=[A-Za-z0-9]{2,5}$)", ".", raw)


def _ensure_item_group(group):
    if frappe.db.exists("Item Group", group):
        return
    parent = (
        frappe.db.get_value("Item Group", ITEM_GROUP_PARENT, "name")
        or ITEM_GROUP_PARENT
    )
    frappe.get_doc(
        {
            "doctype": "Item Group",
            "item_group_name": group,
            "parent_item_group": parent,
            "is_group": 0,
        }
    ).insert(ignore_permissions=True)


def _attach_item_image(item_code, images_dir, group_slug, image_name):
    if not image_name:
        return None
    path = os.path.join(images_dir, group_slug, image_name) if group_slug else ""
    if not path or not os.path.isfile(path):
        flat = os.path.join(images_dir, image_name)
        path = flat if os.path.isfile(flat) else None
    if not path:
        return None
    existing = frappe.db.get_value(
        "File",
        {
            "attached_to_doctype": "Item",
            "attached_to_name": item_code,
            "file_name": image_name,
        },
        "file_url",
    )
    if existing:
        return existing
    with open(path, "rb") as image_file:
        content = image_file.read()
    saved = save_file(image_name, content, "Item", item_code, decode=False, is_private=0)
    return saved.file_url

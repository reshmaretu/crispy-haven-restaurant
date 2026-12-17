/* =====================================================================
  One-time ERPNext setup (idempotent)
  Creates custom ch_* fields and the walk-in customer at startup.
  ===================================================================== */

import { erp, post, listDocs, resource } from "./erpnext.js";
import { warehouse, walkInCustomer, chBootstrap } from "./config.js";
import { sleep } from "./utils.js";

export const CUSTOM_FIELDS = [
  ["Sales Order", "ch_client_ref", "CH Client Ref", "Data"],
  ["Sales Order", "ch_order_no", "CH Order No", "Data"],
  ["Sales Order", "ch_order_type", "CH Order Type", "Data"],
  ["Sales Order", "ch_payment_status", "CH Payment Status", "Data"],
  ["Sales Order", "ch_fulfillment_status", "CH Fulfillment Status", "Data"],
  ["Sales Order", "ch_payment_method", "CH Payment Method", "Data"],
  ["Sales Order", "ch_created_at", "CH Created At", "Data"],
  ["Sales Order", "ch_paid_at", "CH Paid At", "Data"],
  ["Sales Order", "ch_stock_entry", "CH Stock Entry", "Data"],
  ["Sales Order", "ch_total", "CH Total", "Float"],
  ["Sales Order", "ch_items", "CH Items (JSON)", "Long Text"],
  ["Sales Order", "ch_payment", "CH Payment (JSON)", "Long Text"],
  ["Item", "manual_out_of_stock", "Manual Out Of Stock", "Check"]
];

export async function ensureSetup() {
  const wh = await erp(`${resource("Warehouse")}/${encodeURIComponent(warehouse)}`).catch(() => null);
  if (!wh) {
    console.error(`[setup] Warehouse "${warehouse}" not found in ERPNext. Create it or set ERPNEXT_WAREHOUSE.`);
  } else {
    console.log(`[setup] warehouse "${warehouse}" belongs to company "${wh.company}"`);
  }

  const existing = await listDocs("Custom Field", {
    fields: ["dt", "fieldname"],
    filters: [["dt", "in", ["Sales Order", "Item"]]]
  });
  const have = new Set(existing.map((f) => `${f.dt}.${f.fieldname}`));
  for (const [dt, fieldname, label, fieldtype] of CUSTOM_FIELDS) {
    if (have.has(`${dt}.${fieldname}`)) continue;
    try {
      await post(resource("Custom Field"), { dt, fieldname, label, fieldtype, no_copy: 1 });
      console.log(`[setup] created custom field ${dt}.${fieldname}`);
    } catch (e) {
      console.error(
        `[setup] could not create ${dt}.${fieldname} (${fieldtype}, label "${label}"): ${e.message}. ` +
        "The service user needs the System Manager role, or add the field by hand in Customize Form."
      );
    }
  }

  const customer = await listDocs("Customer", { fields: ["name"], filters: [["name", "=", walkInCustomer]] });
  if (!customer.length) {
    try {
      await post(resource("Customer"), {
        customer_name: walkInCustomer,
        customer_type: "Individual",
        customer_group: "All Customer Groups",
        territory: "All Territories"
      });
      console.log(`[setup] created customer "${walkInCustomer}"`);
    } catch (e) {
      console.error(`[setup] could not create customer "${walkInCustomer}": ${e.message}. Create it by hand in ERPNext.`);
    }
  }
  console.log("[setup] done");
}

export async function bootstrap() {
  if (chBootstrap === false) return;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      await ensureSetup();
      return;
    } catch (e) {
      console.warn(`[setup] attempt ${attempt} failed: ${e.message}`);
      await sleep(5000);
    }
  }
  console.error("[setup] gave up. ERPNext unreachable or the service user can't read Custom Field.");
}

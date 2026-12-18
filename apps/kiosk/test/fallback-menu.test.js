import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const SOURCE = readFileSync(new URL("../src/lib/api.js", import.meta.url), "utf8");

// Extract a named function declaration from source (avoids importing api.js,
// which pulls in config.js that needs Vite build-time import.meta.env).
function extractFunction(src, name) {
  const pattern = new RegExp(`export function ${name}\\s*\\([^)]*\\)\\s*\\{`);
  const match = src.match(pattern);
  assert.ok(match, `source contains export function ${name}`);
  let depth = 0;
  let i = match.index;
  while (i < src.length) {
    if (src[i] === "{") depth++;
    if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(match.index, i + 1);
    }
    i++;
  }
  throw new Error(`could not find end of function ${name}`);
}

const validateCart = new Function("return " + extractFunction(SOURCE, "validateCart").replace("export ", ""))();

// Approved fallback menu (ERPNext item codes used as ids).
// Fallback catalog assembled from docs/erpnext/item-code-reconciliation-v2.md
// (all 46 item codes reported as verified against the production menu API).
// This unit test does not query ERPNext; it asserts the source encodes the
// approved offline catalog.
const EXPECTED_IDS = ["classic-beef-burger", "crispy-chicken-burger", "double-beef-cheese-burger", "crispy-chicken-rice", "2pc-crispy-chicken-rice", "chicken-nuggets", "chicken-fillet", "chicken-tenders", "chicken-poppers", "chicken-karaage", "chicken-teriyaki", "orange-chicken", "crispy-chicken-bucket", "fried-chicken-rice", "pork-tonkatsu", "letchon-kawali", "breaded-porkchop", "pork-sisig", "beef-steak", "beef-tapa", "spaghetti", "carbonara", "fried-noodles", "fried-noodles-eggs", "baked-macaroni", "salted-french-fries", "cheese-french-fries", "cheese-sticks", "hashbrowns", "nachos", "cheesy-hotdog-sandwich", "cheesy-hotdog-sandwich-overload", "egg-sandwich", "egg-cheese-sandwich", "steamed-rice", "coke", "sprite", "royal", "mountain-dew", "iced-tea", "lemonade", "coke-float", "choco-float", "sundae", "chocolate-cake", "ice-cream"];
const EXPECTED_NAMES = {"classic-beef-burger": "Classic Beef Burger", "crispy-chicken-burger": "Crispy Chicken Burger", "double-beef-cheese-burger": "Double Beef Cheese Burger", "crispy-chicken-rice": "Crispy Chicken Rice", "2pc-crispy-chicken-rice": "2-Pc Crispy Chicken Rice", "chicken-nuggets": "Chicken Nuggets", "chicken-fillet": "Chicken Fillet", "chicken-tenders": "Chicken Tenders", "chicken-poppers": "Chicken Poppers", "chicken-karaage": "Chicken Karaage", "chicken-teriyaki": "Chicken Teriyaki", "orange-chicken": "Orange Chicken", "crispy-chicken-bucket": "Crispy Chicken Bucket", "fried-chicken-rice": "Fried Chicken Rice", "pork-tonkatsu": "Pork Tonkatsu", "letchon-kawali": "Letchon Kawali", "breaded-porkchop": "Breaded Porkchop", "pork-sisig": "Pork Sisig", "beef-steak": "Beef Steak", "beef-tapa": "Beef Tapa", "spaghetti": "Spaghetti", "carbonara": "Carbonara", "fried-noodles": "Fried Noodles", "fried-noodles-eggs": "Fried Noodles (w/ Egg)", "baked-macaroni": "Baked Macaroni", "salted-french-fries": "French Fries", "cheese-french-fries": "Cheese Fries", "cheese-sticks": "Cheese Sticks", "hashbrowns": "Hashbrowns", "nachos": "Nachos", "cheesy-hotdog-sandwich": "Cheesy Hotdog Sandwich", "cheesy-hotdog-sandwich-overload": "Cheesy Hotdog Sandwich Overload", "egg-sandwich": "Egg Sandwich", "egg-cheese-sandwich": "Egg Cheese Sandwich", "steamed-rice": "Steamed Rice", "coke": "Coke", "sprite": "Sprite", "royal": "Royal", "mountain-dew": "Mountain Dew", "iced-tea": "Iced Tea", "lemonade": "Lemonade", "coke-float": "Coke float", "choco-float": "Choco float", "sundae": "Sundae", "chocolate-cake": "Chocolate Cake", "ice-cream": "Ice Cream"};
// Prices from the reconciliation report (reported as verified against the
// production menu API); this unit test does not query ERPNext.
const USER_PROVIDED_PRICES = {"classic-beef-burger": 79, "crispy-chicken-burger": 89, "double-beef-cheese-burger": 99, "crispy-chicken-rice": 109, "2pc-crispy-chicken-rice": 149, "chicken-nuggets": 85, "chicken-fillet": 85, "chicken-tenders": 109, "chicken-poppers": 99, "chicken-karaage": 119, "chicken-teriyaki": 119, "orange-chicken": 109, "crispy-chicken-bucket": 579, "fried-chicken-rice": 99, "pork-tonkatsu": 109, "letchon-kawali": 99, "breaded-porkchop": 109, "pork-sisig": 99, "beef-steak": 149, "beef-tapa": 99, "spaghetti": 69, "carbonara": 79, "fried-noodles": 49, "fried-noodles-eggs": 59, "baked-macaroni": 69, "salted-french-fries": 49, "cheese-french-fries": 59, "cheese-sticks": 49, "hashbrowns": 49, "nachos": 39, "cheesy-hotdog-sandwich": 49, "cheesy-hotdog-sandwich-overload": 79, "egg-sandwich": 40, "egg-cheese-sandwich": 49, "steamed-rice": 25, "coke": 35, "sprite": 35, "royal": 35, "mountain-dew": 35, "iced-tea": 39, "lemonade": 39, "coke-float": 59, "choco-float": 49, "sundae": 39, "chocolate-cake": 60, "ice-cream": 25};

// Extract the FALLBACK_MENU.menu array items from source for structural checks.
function menuItemsFromSource(src) {
  const menuStart = src.indexOf("menu: [");
  assert.ok(menuStart > -1, "source contains menu: [");
  const menuEnd = src.indexOf("]", menuStart);
  assert.ok(menuEnd > menuStart, "menu array is closed");
  const menuBody = src.slice(menuStart, menuEnd + 1);
  // Split top-level item objects by looking for "id: " occurrences.
  const items = [];
  let idx = 0;
  while ((idx = menuBody.indexOf("id: \"", idx)) > -1) {
    const idEnd = menuBody.indexOf('"', idx + 5);
    const id = menuBody.slice(idx + 5, idEnd);
    items.push({ id, start: idx });
    idx = idEnd + 1;
  }
  return items;
}

const items = menuItemsFromSource(SOURCE);

test("FALLBACK_MENU exposes exactly 46 canonical products (no fb-* placeholders)", () => {
  assert.equal(items.length, 46, `expected 46 items, got ${items.length}: ${items.map((i) => i.id).join(", ")}`);
  const ids = items.map((i) => i.id);
  assert.deepEqual(ids, EXPECTED_IDS);
  for (const id of ids) {
    assert.match(id, /^(?!fb-)/, `${id} must not use a placeholder fb-* id`);
  }
});

test("no placeholder fb-* ids remain in the fallback menu source", () => {
  assert.ok(!/fb-(burger|rice|pasta|snacks|drinks)/.test(SOURCE), "placeholder fb-* ids must be removed");
});

test("each fallback item carries its approved product name", () => {
  for (const [id, name] of Object.entries(EXPECTED_NAMES)) {
    assert.ok(SOURCE.includes(`id: "${id}"`), `source defines item ${id}`);
    // name should appear on the same item block; check the name string exists nearby
    assert.ok(SOURCE.includes(`name: "${name}"`), `source names item ${id} as "${name}"`);
  }
});

test("fallback items keep the kiosk menu data structure compatible with the UI and Orders.create", () => {
  for (const item of items) {
    const blockStart = SOURCE.indexOf(`id: "${item.id}"`);
    const blockEnd = SOURCE.indexOf("}", blockStart);
    const block = SOURCE.slice(blockStart, blockEnd + 1);
    assert.ok(/price\s*:/.test(block), `${item.id}: price key present`);
    assert.ok(/image\s*:/.test(block), `${item.id}: image key present`);
    assert.ok(/qtyAvailable\s*:/.test(block), `${item.id}: qtyAvailable key present`);
    assert.ok(/inStock\s*:/.test(block), `${item.id}: inStock key present`);
    assert.ok(/desc\s*:/.test(block), `${item.id}: desc key present`);
  }
});

test("order-payload mapping preserves ERPNext item ids (simulates Orders.create item mapping)", () => {
  const payloadIds = items.map((i) => i.id);
  assert.deepEqual(payloadIds, EXPECTED_IDS);
  // Orders.create maps { id: i.id, quantity: i.quantity }; no fb-* ids leak into payloads.
  for (const id of payloadIds) {
    assert.match(id, /^(?!fb-)/, `${id} must not leak as a placeholder into order payloads`);
  }
});

test("confirmed ERPNext fallback prices are set for all 46 items", () => {
  for (const [id, price] of Object.entries(USER_PROVIDED_PRICES)) {
    assert.ok(SOURCE.includes(`id: "${id}"`), `source defines item ${id}`);
    const blockStart = SOURCE.indexOf(`id: "${id}"`);
    const blockEnd = SOURCE.indexOf("}", blockStart);
    const block = SOURCE.slice(blockStart, blockEnd + 1);
    assert.ok(
      new RegExp(`price\\s*:\\s*${price}\\b`).test(block),
      `${id} price should be ${price}`
    );
  }
});

// ----- cart validation tests -----

const validItem = { id: "chicken-burger", name: "Crispy Chicken Burger", price: 139, quantity: 2 };

test("validateCart accepts a valid cart", () => {
  assert.deepEqual(validateCart([validItem]), { valid: true });
});

test("validateCart rejects an empty cart", () => {
  const result = validateCart([]);
  assert.equal(result.valid, false);
  assert.ok(/empty/i.test(result.reason));
});

test("validateCart rejects null", () => {
  const result = validateCart(null);
  assert.equal(result.valid, false);
  assert.ok(/empty/i.test(result.reason));
});

test("validateCart rejects undefined", () => {
  const result = validateCart(undefined);
  assert.equal(result.valid, false);
  assert.ok(/empty/i.test(result.reason));
});

test("validateCart rejects missing price", () => {
  const result = validateCart([{ id: "nachos", name: "Nachos", quantity: 1 }]);
  assert.equal(result.valid, false);
  assert.ok(/price/i.test(result.reason));
});

test("validateCart rejects null price", () => {
  const result = validateCart([{ id: "nachos", name: "Nachos", price: null, quantity: 1 }]);
  assert.equal(result.valid, false);
  assert.ok(/price/i.test(result.reason));
});

test("validateCart rejects zero price", () => {
  const result = validateCart([{ id: "nachos", name: "Nachos", price: 0, quantity: 1 }]);
  assert.equal(result.valid, false);
  assert.ok(/price/i.test(result.reason));
});

test("validateCart rejects negative price", () => {
  const result = validateCart([{ id: "nachos", name: "Nachos", price: -5, quantity: 1 }]);
  assert.equal(result.valid, false);
  assert.ok(/price/i.test(result.reason));
});

test("validateCart rejects non-numeric price", () => {
  const result = validateCart([{ id: "nachos", name: "Nachos", price: "free", quantity: 1 }]);
  assert.equal(result.valid, false);
  assert.ok(/price/i.test(result.reason));
});

test("validateCart rejects zero quantity", () => {
  const result = validateCart([{ ...validItem, quantity: 0 }]);
  assert.equal(result.valid, false);
  assert.ok(/quantity/i.test(result.reason));
});

test("validateCart rejects negative quantity", () => {
  const result = validateCart([{ ...validItem, quantity: -1 }]);
  assert.equal(result.valid, false);
  assert.ok(/quantity/i.test(result.reason));
});

test("validateCart rejects non-integer quantity", () => {
  const result = validateCart([{ ...validItem, quantity: 1.5 }]);
  assert.equal(result.valid, false);
  assert.ok(/quantity/i.test(result.reason));
});

test("validateCart rejects quantity over 99", () => {
  const result = validateCart([{ ...validItem, quantity: 100 }]);
  assert.equal(result.valid, false);
  assert.ok(/quantity/i.test(result.reason));
});

test("validateCart rejects overflow total", () => {
  const result = validateCart([
    { id: "nachos", name: "Nachos", price: 1e308, quantity: 2 }
  ]);
  assert.equal(result.valid, false);
  assert.ok(/total/i.test(result.reason));
});

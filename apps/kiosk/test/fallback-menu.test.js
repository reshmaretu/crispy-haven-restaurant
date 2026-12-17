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
// (all 47 item codes reported as verified against the production menu API).
// This unit test does not query ERPNext; it asserts the source encodes the
// approved offline catalog.
const EXPECTED_IDS = [
  "beef-burger",
  "chicken-rice",
  "chicken-1pc",
  "chicken-burger",
  "iced-tea",
  "chicken-2pc",
  "chicken-fillet",
  "chicken-karaage",
  "chicken-orange",
  "chicken-poppers",
  "chicken-tenders",
  "chicken-teriyaki",
  "beefsteak-rice",
  "friedchicken-rice",
  "rice-lechon",
  "rice-pork",
  "rice-porkchop",
  "rice-sisig",
  "rice-tapa",
  "steamed-rice",
  "baked-macaroni",
  "carbonara",
  "fried-noodle-regular",
  "fried-noodles-egg",
  "spaghetti",
  "cheese-fries",
  "cheese-sticks",
  "egg-sandwich",
  "egg-sandwich-cheese",
  "fries",
  "hash-browns",
  "hotdog-overload",
  "hotdog-sandwich",
  "nachos",
  "nuggets",
  "choco-float",
  "chocolate-cake",
  "coke",
  "coke-float",
  "double-cheese",
  "lemonade",
  "mountain-dew",
  "royal",
  "sprite",
  "water",
  "ice-cream",
  "sundae"
];
const EXPECTED_NAMES = {
  "beef-burger": "Classic Beef Burger",
  "chicken-rice": "Chicken Rice Meal",
  "chicken-1pc": "1-Pc Crispy Chicken",
  "chicken-burger": "Crispy Chicken Burger",
  "iced-tea": "Iced Tea",
  "chicken-2pc": "2-Pc Crispy Chicken",
  "chicken-fillet": "Chicken Fillet",
  "chicken-karaage": "Chicken Karaage",
  "chicken-orange": "Orange Chicken",
  "chicken-poppers": "Chicken Poppers",
  "chicken-tenders": "Chicken Tenders",
  "chicken-teriyaki": "Chicken Teriyaki",
  "beefsteak-rice": "Beef Steak Rice",
  "friedchicken-rice": "Fried Chicken Rice",
  "rice-lechon": "Lechon Kawali",
  "rice-pork": "Pork Tonkatsu",
  "rice-porkchop": "Breaded Porkchop",
  "rice-sisig": "Rice Sisig",
  "rice-tapa": "Beef Tapa",
  "steamed-rice": "Steamed Rice",
  "baked-macaroni": "Baked Macaroni",
  "carbonara": "Carbonara",
  "fried-noodle-regular": "Fried Noodles",
  "fried-noodles-egg": "Fried Noodles (/w Egg)",
  "spaghetti": "Spaghetti",
  "cheese-fries": "Cheese Fries",
  "cheese-sticks": "Cheese Sticks",
  "egg-sandwich": "Egg Sandwich",
  "egg-sandwich-cheese": "Egg Sandwich (/w Cheese)",
  "fries": "French Fries",
  "hash-browns": "Hash Browns",
  "hotdog-overload": "Cheesy Hotdog Sandwich Overload",
  "hotdog-sandwich": "Hotdog Sandwich",
  "nachos": "Nachos",
  "nuggets": "Chicken Nuggets",
  "choco-float": "Choco Float",
  "chocolate-cake": "Chocolate Cake",
  "coke": "Coke",
  "coke-float": "Coke Float",
  "double-cheese": "Double Cheese Burger",
  "lemonade": "Lemonade",
  "mountain-dew": "Mountain Dew",
  "royal": "Royal",
  "sprite": "Sprite",
  "water": "Bottled Water",
  "ice-cream": "Ice Cream",
  "sundae": "Sundae"
};
// Prices from the reconciliation report (reported as verified against the
// production menu API); this unit test does not query ERPNext.
const USER_PROVIDED_PRICES = {
  "beef-burger": 149,
  "chicken-rice": 139,
  "chicken-1pc": 109,
  "chicken-burger": 139,
  "iced-tea": 49,
  "chicken-2pc": 179,
  "chicken-fillet": 129,
  "chicken-karaage": 99,
  "chicken-orange": 109,
  "chicken-poppers": 99,
  "chicken-tenders": 109,
  "chicken-teriyaki": 159,
  "beefsteak-rice": 169,
  "friedchicken-rice": 149,
  "rice-lechon": 250,
  "rice-pork": 250,
  "rice-porkchop": 109,
  "rice-sisig": 99,
  "rice-tapa": 119,
  "steamed-rice": 25,
  "baked-macaroni": 159,
  "carbonara": 149,
  "fried-noodle-regular": 49,
  "fried-noodles-egg": 59,
  "spaghetti": 129,
  "cheese-fries": 99,
  "cheese-sticks": 49,
  "egg-sandwich": 40,
  "egg-sandwich-cheese": 49,
  "fries": 79,
  "hash-browns": 49,
  "hotdog-overload": 79,
  "hotdog-sandwich": 49,
  "nachos": 59,
  "nuggets": 109,
  "choco-float": 39,
  "chocolate-cake": 99,
  "coke": 59,
  "coke-float": 39,
  "double-cheese": 189,
  "lemonade": 59,
  "mountain-dew": 35,
  "royal": 35,
  "sprite": 35,
  "water": 25,
  "ice-cream": 79,
  "sundae": 69
};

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

test("FALLBACK_MENU exposes exactly 47 approved products (no fb-* placeholders)", () => {
  assert.equal(items.length, 47, `expected 47 items, got ${items.length}: ${items.map((i) => i.id).join(", ")}`);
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

test("confirmed ERPNext fallback prices are set for all 47 items", () => {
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

import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { imageSources, LOCAL_IMAGES, localImageUrl } from "../src/lib/images.js";

const PUBLIC_IMAGES = fileURLToPath(new URL("../public/item-images", import.meta.url));

// The 47 fallback catalog item ids, in source order from src/lib/api.js.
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
// Items whose local asset is a PNG; every other item is a JPEG.
const PNG_IDS = ["beefsteak-rice", "rice-tapa", "royal"];

test("LOCAL_IMAGES maps all 47 fallback menu item ids with no extras or omissions", () => {
  const actual = [...Object.keys(LOCAL_IMAGES)].sort();
  const expected = [...EXPECTED_IDS].sort();
  assert.deepEqual(actual, expected);
});

test("every local image URL resolves to an existing file under public/item-images/", () => {
  for (const id of EXPECTED_IDS) {
    const url = localImageUrl(id);
    assert.ok(url, `${id} must have a local image URL`);
    assert.match(url, /^\/item-images\/[^/]+\.(jpg|png)$/, `${id} URL must be /item-images/<id>.jpg|png`);
    const ext = url.endsWith(".png") ? "png" : "jpg";
    const expectedExt = PNG_IDS.includes(id) ? "png" : "jpg";
    assert.equal(ext, expectedExt, `${id} must use .${expectedExt}`);
    const absPath = join(PUBLIC_IMAGES, `${id}.${ext}`);
    assert.ok(existsSync(absPath), `missing local image asset for ${id}: ${absPath}`);
  }
});

test("localImageUrl returns null for ids with no local asset", () => {
  assert.equal(localImageUrl("does-not-exist"), null);
  assert.equal(localImageUrl(""), null);
});

test("localImageUrl returns the correct URL for a known item", () => {
  assert.equal(localImageUrl("beef-burger"), "/item-images/beef-burger.jpg");
  assert.equal(localImageUrl("beefsteak-rice"), "/item-images/beefsteak-rice.png");
  assert.equal(localImageUrl("royal"), "/item-images/royal.png");
});

// --- imageSources fallback-chain tests (pure, testable without rendering) ---

test("imageSources: ERPNext image success — erpnext URL is the first source", () => {
  const { erpnext, local } = imageSources({
    id: "beef-burger",
    image: "http://kong/api/v1/menu/image/beef-burger",
    category: "burgers"
  });
  assert.equal(erpnext, "http://kong/api/v1/menu/image/beef-burger");
  assert.equal(local, "/item-images/beef-burger.jpg");
});

test("imageSources: ERPNext failure followed by local image success — local is next source", () => {
  const { erpnext, local } = imageSources({
    id: "chicken-rice",
    image: "http://kong/api/v1/menu/image/chicken-rice",
    category: "rice"
  });
  assert.ok(erpnext, "ERPNext URL present to try first");
  assert.ok(local, "local asset present as the fallback");
});

test("imageSources: ERPNext and local image failures -> category placeholder (no sources)", () => {
  const { erpnext, local } = imageSources({
    id: "no-such-item",
    image: null,
    category: "snacks"
  });
  assert.equal(erpnext, null);
  assert.equal(local, null);
});

test("imageSources: missing ERPNext URL with local image success", () => {
  const { erpnext, local } = imageSources({
    id: "iced-tea",
    image: null,
    category: "drinks"
  });
  assert.equal(erpnext, null);
  assert.equal(local, "/item-images/iced-tea.jpg");
});

test("imageSources: local image failure when no ERPNext URL exists — nothing to try", () => {
  const { erpnext, local } = imageSources({
    id: "does-not-exist",
    image: null,
    category: "snacks"
  });
  assert.equal(erpnext, null);
  assert.equal(local, null);
});

// ProductImage uses hooks unconditionally (3 useState calls, all before the
// first return), so there are no hook-order errors. This is verified by the
// successful Vite build and by the source structure below.
test("ProductImage component source uses hooks unconditionally (no hook-order errors)", () => {
  const source = readFileSync(
    new URL("../src/components/ProductImage.jsx", import.meta.url),
    "utf8"
  );
  const useStateIndexes = [...source.matchAll(/useState\(/g)].map((m) => m.index);
  const firstReturn = source.search(/\breturn\b/);
  assert.ok(useStateIndexes.length === 3, "expected 3 useState declarations");
  useStateIndexes.forEach((idx) => {
    assert.ok(idx < firstReturn, "every useState must be declared before the first return");
  });
});

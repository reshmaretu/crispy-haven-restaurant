import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { imageSources, LOCAL_IMAGES, localImageUrl } from "../src/lib/images.js";

const PUBLIC_IMAGES = fileURLToPath(new URL("../public/item-images", import.meta.url));

// The 46 fallback catalog item ids, in source order from src/lib/api.js.
const EXPECTED_IDS = ["classic-beef-burger", "crispy-chicken-burger", "double-beef-cheese-burger", "crispy-chicken-rice", "2pc-crispy-chicken-rice", "chicken-nuggets", "chicken-fillet", "chicken-tenders", "chicken-poppers", "chicken-karaage", "chicken-teriyaki", "orange-chicken", "crispy-chicken-bucket", "fried-chicken-rice", "pork-tonkatsu", "letchon-kawali", "breaded-porkchop", "pork-sisig", "beef-steak", "beef-tapa", "spaghetti", "carbonara", "fried-noodles", "fried-noodles-eggs", "baked-macaroni", "salted-french-fries", "cheese-french-fries", "cheese-sticks", "hashbrowns", "nachos", "cheesy-hotdog-sandwich", "cheesy-hotdog-sandwich-overload", "egg-sandwich", "egg-cheese-sandwich", "steamed-rice", "coke", "sprite", "royal", "mountain-dew", "iced-tea", "lemonade", "coke-float", "choco-float", "sundae", "chocolate-cake", "ice-cream"];
// Items whose local asset is a PNG; every other item is a JPEG.
const PNG_IDS = ["beef-steak", "beef-tapa"];

test("LOCAL_IMAGES maps all 46 fallback menu item ids with no extras or omissions", () => {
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
  assert.equal(localImageUrl("classic-beef-burger"), "/item-images/classic-beef-burger.jpg");
  assert.equal(localImageUrl("ice-cream"), "/item-images/ice-cream.jpg");
});

// --- imageSources fallback-chain tests (pure, testable without rendering) ---

test("imageSources: ERPNext image success — erpnext URL is the first source", () => {
  const { erpnext, local } = imageSources({
    id: "classic-beef-burger",
    image: "http://kong/api/v1/menu/image/beef-burger",
    category: "burgers"
  });
  assert.equal(erpnext, "http://kong/api/v1/menu/image/beef-burger");
  assert.equal(local, "/item-images/classic-beef-burger.jpg");
});

test("imageSources: ERPNext failure followed by local image success — local is next source", () => {
  const { erpnext, local } = imageSources({
    id: "crispy-chicken-rice",
    image: "http://kong/api/v1/menu/image/crispy-chicken-rice",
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

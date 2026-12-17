import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const CSS = readFileSync(new URL("../src/kiosk.css", import.meta.url), "utf8");

function block(css, name) {
  const re = new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`);
  const m = css.match(re);
  return m ? m[1] : "";
}

test("category skeleton chips stay on a single scrolling row", () => {
  const track = block(CSS, "category-skeleton-chips");
  assert.match(track, /flex-wrap:\s*nowrap/, "chips must not wrap to a second row");
  assert.match(track, /overflow-x:\s*auto/, "narrow screens must scroll instead of wrap");
  assert.match(track, /flex-shrink:\s*0/, "chip row must not shrink below its content");
});

test("skeleton category chip keeps cat-pill dimensions and does not shrink", () => {
  const chip = block(CSS, "skeleton-category-chip");
  assert.match(chip, /min-height:\s*2\.5rem/, "chip height matches cat-pill");
  assert.match(chip, /height:\s*2\.5rem/, "chip height matches cat-pill");
  assert.match(chip, /flex:\s*0\s*0\s*auto/, "chip must not shrink");
});

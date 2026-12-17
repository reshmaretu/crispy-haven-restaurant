import assert from "node:assert/strict";
import test from "node:test";
import { normalizeUtcTimestamp } from "./date-time.js";

test("naive Frappe datetimes are normalized as UTC", () => {
  assert.equal(normalizeUtcTimestamp("2026-12-02 10:36:00"), "2026-12-02T10:36:00Z");
  assert.equal(normalizeUtcTimestamp("2026-12-02T10:36"), "2026-12-02T10:36Z");
});

test("explicit offsets and date-only values are preserved", () => {
  assert.equal(normalizeUtcTimestamp("2026-12-02T10:36:00+08:00"), "2026-12-02T10:36:00+08:00");
  assert.equal(normalizeUtcTimestamp("2026-12-02"), "2026-12-02");
  assert.equal(normalizeUtcTimestamp(null), null);
});

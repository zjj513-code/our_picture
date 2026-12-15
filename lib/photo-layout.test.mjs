// Layout rules shared by the admin preview and the public site.
import assert from "node:assert/strict";
import { createSpreads, describePlacement, normalizeLayout, seriesRows } from "./photo-layout.ts";
import { displayLocation, formatMomentDate } from "./display.ts";

const photo = (id, layout, width = 1536, height = 1024) => ({ id, layout, width, height });
const shape = (spreads) => spreads.map(({ kind, photos, fallback }) => `${kind}:${photos.map(({ id }) => id).join("+")}${fallback ? `!${fallback}` : ""}`);

// Legacy records (no layout field) keep the original rhythm exactly.
const legacy = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => ({ id, width: 1536, height: 1024 }));
assert.deepEqual(shape(createSpreads(legacy)), [
  "single-large:a", "pair:b+c", "single-large:d", "pair:e+f", "single-narrow:g", "single-large:h",
]);
// Auto pair without a partner becomes a narrow single.
assert.deepEqual(shape(createSpreads(legacy.slice(0, 2))), ["single-large:a", "single-narrow:b"]);

// Cover: first photo is the cover, rhythm continues from the second step.
assert.deepEqual(shape(createSpreads(legacy.slice(0, 4), { cover: true })), ["cover:a", "pair:b+c", "single-large:d"]);
// The cover is always a single; its own "pair" choice does not consume the next photo.
assert.deepEqual(shape(createSpreads([photo("a", "pair"), photo("b", "auto")], { cover: true })), ["cover:a", "single-narrow:b"]);
assert.deepEqual(shape(createSpreads([], { cover: true })), []);

// Explicit layouts.
assert.deepEqual(shape(createSpreads([photo("a", "large"), photo("b", "small"), photo("c", "portrait", 1024, 1536)])), [
  "single-large:a", "single-narrow:b", "single-portrait:c",
]);
// Pair takes the next photo whatever its own setting; a lone pair falls back.
assert.deepEqual(shape(createSpreads([photo("a", "pair"), photo("b", "large"), photo("c", "pair")])), [
  "pair:a+b", "single-narrow:c!lone-pair",
]);
// Auto pairs never steal an explicitly laid-out photo.
assert.deepEqual(shape(createSpreads([photo("a"), photo("b"), photo("c", "large")])), ["single-large:a", "single-narrow:b", "single-large:c"]);
// Consecutive series photos group together; a lone series photo is a large single.
const series = createSpreads([photo("a", "series"), photo("b", "series"), photo("c", "series"), photo("d", "series"), photo("e", "large"), photo("f", "series")]);
assert.deepEqual(shape(series), ["series:a+b+c+d", "single-large:e", "single-large:f!lone-series"]);
assert.deepEqual(series[0].rows.map((row) => row.map(({ id }) => id).join("")), ["ab", "cd"]);
assert.deepEqual(seriesRows([1, 2, 3, 4, 5, 6, 7]).map((row) => row.length), [3, 2, 2]);
assert.deepEqual(seriesRows([1, 2, 3]).map((row) => row.length), [3]);
assert.deepEqual(seriesRows([1, 2, 3, 4, 5]).map((row) => row.length), [3, 2]);

// Unknown values are treated as auto; every photo is placed exactly once, in order.
assert.equal(normalizeLayout("giant"), "auto");
const mixed = ["auto", "pair", "series", "series", "small", "portrait", "pair", "auto", "large", "series"].map((layout, index) => photo(`p${index}`, layout));
for (const cover of [false, true]) {
  const placed = createSpreads(mixed, { cover }).flatMap(({ photos }) => photos.map(({ id }) => id));
  assert.deepEqual(placed, mixed.map(({ id }) => id));
  assert.equal(describePlacement(createSpreads(mixed, { cover })).size, mixed.length);
}
// Presentation-only place names.
assert.equal(displayLocation("tianjin"), "Tianjin");
assert.equal(displayLocation(" kamakura "), "Kamakura");
assert.equal(displayLocation("xi’an"), "Xi’an");
assert.equal(displayLocation("Development only"), null);
assert.equal(displayLocation("乌兰察布"), "乌兰察布");
assert.equal(displayLocation(null), null);
assert.equal(formatMomentDate("2026-09-26"), "26 SEPT 2026");
console.log("photo layout checks passed");

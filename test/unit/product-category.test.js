import test from "node:test";
import assert from "node:assert/strict";
import { inCategory, parseExtraCategoryIds, productCategoryIds } from "../../src/modules/products/product-category.js";
import { normalizeBulkProduct, resolveExtraCategoryCell } from "../../src/modules/admin/admin-response.service.js";

const ACADEMIC = "6a7f749b9873af68f8312301";
const PEDIATRICS = "6a7f749b9873af68f8312302";
const NURSING = "6a7f749b9873af68f8312303";
const byName = new Map([
  ["academic", ACADEMIC],
  ["pediatrics", PEDIATRICS],
  ["dermatology, venereology and leprosy", NURSING],
]);

test("inCategory matches the main category or an extra one", () => {
  assert.deepEqual(inCategory(PEDIATRICS), { $or: [{ category_id: PEDIATRICS }, { extra_category_ids: PEDIATRICS }] });
  assert.deepEqual(inCategory([PEDIATRICS, NURSING, PEDIATRICS]), {
    $or: [{ category_id: { $in: [PEDIATRICS, NURSING] } }, { extra_category_ids: { $in: [PEDIATRICS, NURSING] } }],
  });
});

test("productCategoryIds lists the main category first, without repeats, populated or not", () => {
  assert.deepEqual(
    productCategoryIds({ category_id: { _id: ACADEMIC, name: "Academic" }, extra_category_ids: [PEDIATRICS, ACADEMIC] }),
    [ACADEMIC, PEDIATRICS],
  );
  assert.deepEqual(productCategoryIds({ category_id: ACADEMIC }), [ACADEMIC]);
});

test("parseExtraCategoryIds reads arrays, JSON strings and separated ids, and drops the main category", () => {
  assert.deepEqual(parseExtraCategoryIds([PEDIATRICS, ACADEMIC], ACADEMIC), { ids: [PEDIATRICS], invalid: [] });
  assert.deepEqual(parseExtraCategoryIds(JSON.stringify([PEDIATRICS, NURSING]), ACADEMIC).ids, [PEDIATRICS, NURSING]);
  assert.deepEqual(parseExtraCategoryIds(`${PEDIATRICS}|${PEDIATRICS}`, ACADEMIC).ids, [PEDIATRICS]);
  assert.deepEqual(parseExtraCategoryIds("", ACADEMIC), { ids: [], invalid: [] });
  assert.deepEqual(parseExtraCategoryIds(["nope"], ACADEMIC).invalid, ["nope"]);
});

test("the sheet's extra categories cell takes names (with commas) or ids, | separated", () => {
  assert.deepEqual(resolveExtraCategoryCell("Pediatrics | Dermatology, Venereology and Leprosy", byName, ACADEMIC), [PEDIATRICS, NURSING]);
  assert.deepEqual(resolveExtraCategoryCell(`academic|${PEDIATRICS}`, byName, ACADEMIC), [PEDIATRICS]);
  assert.deepEqual(resolveExtraCategoryCell("", byName, ACADEMIC), []);
  assert.deepEqual(resolveExtraCategoryCell("none", byName, ACADEMIC), []);
  assert.equal(resolveExtraCategoryCell("Pediatrics | Astrology", byName, ACADEMIC), null);
});

test("a bulk row carries its extra categories, and an unknown one marks the row", () => {
  const row = { name: "Book", price: "100", category: "Academic", extra_categories: "Pediatrics" };
  assert.deepEqual(normalizeBulkProduct(row, byName).extra_category_ids, [PEDIATRICS]);
  assert.equal(normalizeBulkProduct({ ...row, extra_categories: "Unknown" }, byName).extra_category_ids, null);
  assert.deepEqual(normalizeBulkProduct({ ...row, extra_categories: undefined }, byName).extra_category_ids, []);
});

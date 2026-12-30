import test from "node:test";
import assert from "node:assert/strict";
import { normalizeBookFormat, normalizeFormatList } from "../../src/modules/products/book-format.js";

test("supplier paperback spellings become Paperback", () => {
  for (const value of ["Paper Back", "PAPER BACK", "PB", "B/PB", "Trade Paperback", "TPB", "Dpb", "Perfect binding", "Paerback", "Centre Pin"]) {
    assert.equal(normalizeBookFormat(value), "Paperback", value);
  }
});

test("supplier hardcover spellings become Hardcover", () => {
  for (const value of ["Hard Back", "HARDBACK", "Hard Cover", "HARDCOVER", "HC", "HB", "Hardbound"]) {
    assert.equal(normalizeBookFormat(value), "Hardcover", value);
  }
});

test("sets, board books and other labels are kept as typed", () => {
  for (const value of ["Board Book", "Box Set", "Pack of 6 Books", "Standard", "A4"]) {
    assert.equal(normalizeBookFormat(value), value);
  }
});

test("a format list is cleaned entry by entry without duplicates", () => {
  assert.equal(normalizeFormatList("PB, Hard Back, paperback"), "Paperback, Hardcover");
  assert.equal(normalizeFormatList(undefined), undefined);
  assert.equal(normalizeFormatList(""), "");
});

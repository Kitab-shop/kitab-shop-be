import assert from "node:assert/strict";
import test from "node:test";

import {
  allowedTypos,
  buildSearchFilter,
  fuzzyMatch,
  isbn10To13,
  isbn13To10,
  isbnPatternSource,
  parseIsbn,
  parseQuery,
  partialMatchThreshold,
  scoreProduct,
} from "../../src/modules/products/product-search.service.js";

const milo = {
  name: "Milo and the Moon Garden",
  author: "Oliver Finch",
  publisher: "Sunbeam Kids",
  brand: "Sunbeam Kids",
  isbn: "978-93-5432-702-7",
  variants: [{ sku: "978-93-5432-702-7-PA" }, { sku: "978-93-5432-702-7-HA" }],
  producthightlight: "28 pages, Ages 2-5, Perfect bedtime read-aloud",
  description: "Milo plants a garden that only blooms under moonlight, in this gentle bedtime story.",
  metaKeywords: ["Oliver Finch", "Sunbeam Kids", "children", "books"],
  language: "English",
  edition: "1st Edition",
  publicationYear: 2021,
};

const novel = {
  name: "The Quiet Between Waves",
  author: "Ana Reyes",
  publisher: "Harbor Press",
  isbn: "978-81-0000-001-1",
  producthightlight: "352 pages, Literary fiction",
  description: "A lighthouse keeper's daughter returns home after twenty years.",
  language: "English",
};

const score = (query, product, context) => scoreProduct(parseQuery(query), product, context);

// --- ISBN -------------------------------------------------------------------

test("ISBN-10 and ISBN-13 convert both ways, including an X check digit", () => {
  assert.equal(isbn10To13("0306406152"), "9780306406157");
  assert.equal(isbn13To10("9780306406157"), "0306406152");
  // 0-439-42089-X: check digit 10, written X.
  assert.equal(isbn10To13("043942089X"), "9780439420891");
  assert.equal(isbn13To10("9780439420891"), "043942089X");
  assert.equal(isbn13To10("9791234567896"), null, "979 ISBNs have no ISBN-10");
});

test("an ISBN is recognised with hyphens, spaces or neither", () => {
  for (const input of ["978-93-5432-702-7", "9789354327027", "978 93 5432 702 7"]) {
    const isbn = parseIsbn(input);
    assert.ok(isbn?.forms.includes("9789354327027"), input);
    assert.equal(isbn.complete, true);
  }
  assert.deepEqual(parseIsbn("043942089x").forms.sort(), ["043942089X", "9780439420891"].sort());
  assert.equal(parseIsbn("5432702").complete, false, "six or more digits is a partial ISBN");
  assert.equal(parseIsbn("2021"), null, "a year is not an ISBN");
  assert.equal(parseIsbn("moon garden"), null);
});

test("the ISBN pattern matches the stored, hyphenated form and the variant SKU", () => {
  const regex = new RegExp(isbnPatternSource("9789354327027"), "i");
  assert.ok(regex.test("978-93-5432-702-7"));
  assert.ok(regex.test("978-93-5432-702-7-PA"));
  assert.ok(regex.test("9789354327027"));
  assert.ok(!regex.test("978-93-5432-702-8"));
});

// --- Parsing ----------------------------------------------------------------

test("queries split into words, ignoring order, case, punctuation and stop words", () => {
  assert.deepEqual(parseQuery("Moon garden, MILO!").tokens, ["moon", "garden", "milo"]);
  assert.deepEqual(parseQuery("The Story of the Moon").tokens, ["story", "moon"]);
  assert.deepEqual(parseQuery("ages 2-5").tokens, ["ages"], "single characters are dropped");
});

test("a query of only stop words still searches for them", () => {
  assert.deepEqual(parseQuery("The Of").tokens, ["the", "of"]);
  assert.deepEqual(parseQuery("The It").tokens, ["it"], "otherwise stop words are dropped");
});

test("Indic scripts stay whole words", () => {
  assert.deepEqual(parseQuery("हिंदी व्याकरण").tokens, ["हिंदी", "व्याकरण"]);
});

test("a four-digit year is recognised, other numbers are not", () => {
  assert.deepEqual(parseQuery("history 2021").years, [2021]);
  assert.deepEqual(parseQuery("1234").years, []);
});

test("every word must match some field: the filter is an AND of per-word ORs", () => {
  const filter = buildSearchFilter(parseQuery("moon garden"));
  assert.equal(filter.$and.length, 2);
  const fields = filter.$and[0].$or.map((clause) => Object.keys(clause)[0]);
  for (const field of ["name", "author", "publisher", "isbn", "description", "language", "metaKeywords"]) {
    assert.ok(fields.includes(field), `${field} is searched`);
  }
});

test("an ISBN query matches only on isbn or variant SKU, never as loose number words", () => {
  const parsed = parseQuery("978-93-5432-702-7");
  assert.deepEqual(parsed.tokens, [], "the printed groups are not searched as words");
  const isbnFields = buildSearchFilter(parsed).$or.map((clause) => Object.keys(clause)[0]);
  assert.deepEqual([...new Set(isbnFields)].sort(), ["isbn", "variants.sku"]);
});

test("a category matching a word is searched by id", () => {
  const categoryIdsByToken = new Map([["children", new Set(["cat1"])]]);
  const filter = buildSearchFilter(parseQuery("children"), { categoryIdsByToken });
  assert.ok(filter.$and[0].$or.some((clause) => clause.category_id?.$in?.includes("cat1")));
});

test("nothing to search yields no filter", () => {
  assert.equal(buildSearchFilter(parseQuery("!!!")), null);
});

// --- Ranking ----------------------------------------------------------------

test("words match at the start of a word, not inside one", () => {
  assert.equal(score("ages", novel).matched, 0, '"ages" must not match "352 pages"');
  assert.equal(score("ages", milo).matched, 1);
  assert.equal(score("garde", milo).matchedOn, "title", "a prefix matches");
});

test("an ISBN match outranks everything, in any printed form", () => {
  for (const query of ["978-93-5432-702-7", "9789354327027"]) {
    const result = score(query, milo);
    assert.equal(result.matchedOn, "isbn");
    assert.ok(result.score >= 1000, query);
  }
  assert.equal(score("9789354327027", novel).score, 0);
});

test("ranking order: exact title > title prefix > author > description", () => {
  const exact = score("milo and the moon garden", milo).score;
  const prefix = score("milo and the", milo).score;
  const author = score("finch", milo).score;
  const description = score("moonlight", milo).score;
  assert.ok(exact > prefix, "exact title beats a title prefix");
  assert.ok(prefix > author, "title beats author");
  assert.ok(author > description, "author beats description");
});

test("words from the description find the book, in any order, and say where they matched", () => {
  const result = score("bedtime gentle blooms", milo);
  assert.equal(result.matched, 3);
  assert.notEqual(result.matchedOn, "title");
});

test("language, edition, keywords, category and year are all matchable", () => {
  assert.equal(score("english", milo).matchedOn, "edition");
  assert.equal(score("1st", milo).matchedOn, "edition");
  assert.equal(score("children", milo).matchedOn, "keywords");
  const categoryIdsByToken = new Map([["picture", new Set(["cat1"])]]);
  assert.equal(
    score("picture", { ...milo, category_id: "cat1" }, { categoryIdsByToken }).matchedOn,
    "category",
  );
  assert.equal(score("2021", milo).matchedOn, "year");
});

test("the partial pass needs at least half the words, and never just one", () => {
  assert.equal(partialMatchThreshold(parseQuery("one two three")), 2);
  assert.equal(partialMatchThreshold(parseQuery("one two three four five")), 3);
});

// --- Typos ------------------------------------------------------------------

test("typo allowance grows with word length, and short words must be exact", () => {
  assert.equal(allowedTypos("abc"), 0);
  assert.equal(allowedTypos("harry"), 1);
  assert.equal(allowedTypos("gardenia"), 2);
});

test("a one-letter typo finds the book", () => {
  assert.equal(fuzzyMatch(parseQuery("Olivr Finch"), milo), 1);
  assert.equal(fuzzyMatch(parseQuery("moon gardn"), milo), 1);
});

test("EVERY word must be close: one near word is not a match", () => {
  // The old scorer accepted a book if any one word was within 2 edits of any
  // word, which is how "ages 2-5" returned 24 of 26 books.
  assert.equal(fuzzyMatch(parseQuery("ages"), novel), null);
  assert.equal(fuzzyMatch(parseQuery("moon zebra"), milo), null);
});

test("numbers are never fuzzy-matched", () => {
  assert.equal(fuzzyMatch(parseQuery("9789354327028"), milo), null);
});

/**
 * Catalogue search: one query parser, one MongoDB filter builder and one scorer,
 * shared by the search page and the header autocomplete.
 *
 * What a shopper types can be any detail of a book — an ISBN with or without
 * hyphens, a title, an author, words remembered from the blurb, a category, a
 * language — in any order. So the query is split into words and each word must
 * match SOME field (AND across words, OR across fields), and the hits are then
 * ranked in JavaScript by which fields they hit.
 *
 * Words match at the START of a word ("harr" finds Harry, "ages" does not find
 * "pages"). This stays on regex rather than a `$text` index: `$text` cannot do
 * prefix matching, and it tokenises a hyphenated ISBN into fragments.
 */
import { productCategoryIds } from "./product-category.js";
import CategoryModel from "../categories/Category.model.js";
import { escapeRegex, normalizeSearchText } from "./product-query.service.js";

const STOP_WORDS = new Set([
  "a", "an", "and", "by", "for", "in", "of", "on", "or", "the", "to", "with",
]);

/** Ceiling on the words that become clauses; a pasted paragraph is not a query. */
const MAX_TOKENS = 8;
const MAX_QUERY_LENGTH = 200;

// Letters, combining marks and digits make up a word. \p{M} matters for
// Devanagari and other Indic scripts, whose vowel signs are marks, not letters:
// without it "हिंदी" would be cut into pieces.
const NON_WORD = /[^\p{L}\p{M}\p{N}]+/u;
const NON_WORD_CLASS = "[^\\p{L}\\p{M}\\p{N}]";

/** Regex source for "this text has a word starting with `token`". Valid in JS (u flag) and MongoDB 8 PCRE. */
const wordStartSource = (token) => `(?:^|${NON_WORD_CLASS})${escapeRegex(token)}`;

const wordStartRegex = (token) => new RegExp(wordStartSource(token), "iu");

/** Lower-cased words of a string, punctuation dropped: "Milo's Moon-Garden" -> "milo s moon garden". */
export const toWords = (value = "") =>
  String(value ?? "")
    .toLowerCase()
    .split(NON_WORD)
    .filter(Boolean);

const toLoose = (value) => toWords(value).join(" ");

// ---------------------------------------------------------------------------
// ISBN

const isbnDigitsOf = (value = "") => String(value ?? "").replace(/[^0-9Xx]/g, "").toUpperCase();

export const isbn10To13 = (isbn10) => {
  const core = `978${isbn10.slice(0, 9)}`;
  const sum = [...core].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
  return `${core}${(10 - (sum % 10)) % 10}`;
};

export const isbn13To10 = (isbn13) => {
  if (!isbn13.startsWith("978")) return null;
  const core = isbn13.slice(3, 12);
  const sum = [...core].reduce((total, digit, index) => total + Number(digit) * (10 - index), 0);
  const check = (11 - (sum % 11)) % 11;
  return `${core}${check === 10 ? "X" : check}`;
};

/**
 * The ISBN forms a query could mean, or null when it does not look like one.
 * A full ISBN-10 also yields its ISBN-13 (and the reverse for 978-prefixed
 * ISBN-13s), because a book stored under one form must be found by the other.
 * Six or more digits on their own count as a partial ISBN.
 */
export const parseIsbn = (raw = "") => {
  const compact = String(raw).replace(/[\s-]/g, "").toUpperCase();
  if (!/^(?:\d{6,13}|\d{9}X)$/.test(compact)) return null;

  const forms = new Set([compact]);
  if (compact.length === 10) forms.add(isbn10To13(compact));
  if (compact.length === 13) {
    const asTen = isbn13To10(compact);
    if (asTen) forms.add(asTen);
  }
  return {
    forms: [...forms],
    complete: compact.length === 10 || compact.length === 13,
  };
};

/** Matches the digits with an optional hyphen or space between any two, as ISBNs are printed. */
export const isbnPatternSource = (digits) =>
  [...digits].map((char) => (char === "X" ? "[xX]" : char)).join("[-\\s]?");

// ---------------------------------------------------------------------------
// Query parsing

export const parseQuery = (input = "") => {
  const raw = String(input ?? "").trim().slice(0, MAX_QUERY_LENGTH);
  const words = [...new Set(toWords(raw))];
  const meaningful = words.filter((word) => word.length > 1 && !STOP_WORDS.has(word));
  // "The It" and the like: every word is a stop word, so search for them anyway
  // rather than for nothing.
  let tokens = (meaningful.length > 0 ? meaningful : words).slice(0, MAX_TOKENS);
  const nextYear = new Date().getFullYear() + 1;
  const isbn = parseIsbn(raw);
  // An ISBN is matched whole, digit for digit. Split into its printed groups
  // ("978", "93", "5432"…) it would match the groups of OTHER ISBNs as words,
  // and a single mistyped digit would still find a book.
  if (isbn) tokens = [];

  return {
    raw,
    phrase: normalizeSearchText(raw),
    loose: toLoose(raw),
    tokens,
    isbn,
    years: tokens
      .filter((token) => /^\d{4}$/.test(token))
      .map(Number)
      .filter((year) => year >= 1800 && year <= nextYear),
    numericOnly: tokens.length > 0 && tokens.every((token) => /^\d+$/.test(token)),
  };
};

// ---------------------------------------------------------------------------
// MongoDB filters

/** Fields a query word is looked for in. Category and year are added per word. */
const TOKEN_FIELDS = [
  "name",
  "author",
  "publisher",
  "brand",
  "isbn",
  "producthightlight",
  "description",
  "metaKeywords",
  "language",
  "edition",
];

const tokenClause = (token, { categoryIdsByToken, years }) => {
  const regex = { $regex: wordStartSource(token), $options: "i" };
  const or = TOKEN_FIELDS.map((field) => ({ [field]: regex }));
  const categoryIds = categoryIdsByToken?.get(token);
  if (categoryIds?.size) or.push({ category_id: { $in: [...categoryIds] } }, { extra_category_ids: { $in: [...categoryIds] } });
  if (/^\d{4}$/.test(token) && years.includes(Number(token))) {
    or.push({ publicationYear: Number(token) });
  }
  return { $or: or };
};

const isbnClause = (isbn) => {
  const or = [];
  for (const form of isbn.forms) {
    const regex = { $regex: isbnPatternSource(form), $options: "i" };
    or.push({ isbn: regex }, { "variants.sku": regex });
  }
  return { $or: or };
};

/** Every query word must match some field — or, for an ISBN-shaped query, the ISBN may match instead. */
export const buildSearchFilter = (parsed, { categoryIdsByToken } = {}) => {
  if (parsed.tokens.length === 0 && !parsed.isbn) return null;
  const context = { categoryIdsByToken, years: parsed.years };
  const allTokens =
    parsed.tokens.length > 0
      ? { $and: parsed.tokens.map((token) => tokenClause(token, context)) }
      : null;
  if (!parsed.isbn) return allTokens;
  return allTokens ? { $or: [allTokens, isbnClause(parsed.isbn)] } : isbnClause(parsed.isbn);
};

/** Any query word matching any field. Candidates for the partial-match pass only. */
export const buildAnyTokenFilter = (parsed, { categoryIdsByToken } = {}) => {
  if (parsed.tokens.length === 0) return null;
  const context = { categoryIdsByToken, years: parsed.years };
  return { $or: parsed.tokens.map((token) => tokenClause(token, context)) };
};

/** Fields the scorer reads. Ranking runs on this projection, not on whole documents. */
export const SEARCH_RANKING_FIELDS =
  "name author publisher brand isbn variants.sku producthightlight description metaKeywords language edition publicationYear category_id extra_category_ids bestseller viewCount createdAt";

/**
 * Category ids whose name has a word starting with each query word. The
 * category list is short, so it is read whole and matched here rather than
 * shipping a regex per word to the database.
 */
export const loadCategoryIdsForTokens = async (tokens = []) => {
  const map = new Map();
  if (tokens.length === 0) return map;
  const categories = await CategoryModel.find({}).select("name").lean();
  for (const token of tokens) {
    const regex = wordStartRegex(token);
    const ids = new Set(
      categories.filter((category) => regex.test(category.name || "")).map((category) => String(category._id)),
    );
    if (ids.size > 0) map.set(token, ids);
  }
  return map;
};

// ---------------------------------------------------------------------------
// Ranking

// Where a query word was found, best first. A title hit says far more about
// what the shopper meant than the same word buried in a blurb.
const FIELD_WEIGHTS = [
  ["title", 40, (product) => product.name],
  ["author", 30, (product) => product.author],
  ["isbn", 25, (product) => product.isbn],
  ["publisher", 20, (product) => [product.publisher, product.brand].filter(Boolean).join(" ")],
  ["keywords", 15, (product) => (Array.isArray(product.metaKeywords) ? product.metaKeywords.join(" ") : product.metaKeywords)],
  ["edition", 10, (product) => [product.edition, product.language].filter(Boolean).join(" ")],
  ["highlights", 8, (product) => product.producthightlight],
  ["description", 5, (product) => product.description],
];

const CATEGORY_WEIGHT = 15;
const YEAR_WEIGHT = 10;
const WHOLE_WORD_BONUS = 5;

// Main category and any extra ones: a book listed under Pediatrics matches "pediatrics".
const productCategoryIdList = (product) => productCategoryIds(product);

const productIsbns = (product) =>
  [product.isbn, ...(product.variants || []).map((variant) => variant?.sku)]
    .map(isbnDigitsOf)
    .filter((digits) => digits.length >= 6);

const isbnScore = (parsed, product) => {
  if (!parsed.isbn) return 0;
  const stored = productIsbns(product);
  if (stored.length === 0) return 0;
  // A variant SKU is "<isbn>-PA": its digits start with the ISBN.
  if (parsed.isbn.complete && parsed.isbn.forms.some((form) => stored.some((digits) => digits === form || digits.startsWith(form)))) {
    return 1000;
  }
  if (parsed.isbn.forms.some((form) => stored.some((digits) => digits.includes(form)))) return 400;
  return 0;
};

/**
 * How well a product matches a parsed query. Higher is better.
 *
 * Returns the score, how many query words it matched (the partial pass needs
 * it) and the field that matched best (the autocomplete shows it, so a hit in
 * the description does not look random).
 */
export const scoreProduct = (parsed, product = {}, { categoryIdsByToken } = {}) => {
  let score = 0;
  let matchedOn = null;
  let bestWeight = 0;

  const isbn = isbnScore(parsed, product);
  if (isbn > 0) {
    score += isbn;
    matchedOn = "isbn";
    bestWeight = Infinity;
  }

  const title = toLoose(product.name);
  if (parsed.loose && title) {
    let phraseScore = 0;
    if (title === parsed.loose) phraseScore = 500;
    else if (title.startsWith(`${parsed.loose} `)) phraseScore = 300;
    else if (` ${title} `.includes(` ${parsed.loose} `)) phraseScore = 200;
    if (phraseScore > 0) {
      score += phraseScore;
      if (bestWeight < Infinity) {
        matchedOn = "title";
        bestWeight = 1000;
      }
    }
  }

  const categoryIds = productCategoryIdList(product);
  let matched = 0;
  for (const token of parsed.tokens) {
    const regex = wordStartRegex(token);
    const wholeWord = new RegExp(`(?:^|${NON_WORD_CLASS})${escapeRegex(token)}(?:$|${NON_WORD_CLASS})`, "iu");
    let tokenBest = 0;
    let tokenField = null;
    for (const [field, weight, read] of FIELD_WEIGHTS) {
      if (weight <= tokenBest) break;
      const value = read(product);
      if (!value || !regex.test(value)) continue;
      tokenBest = weight + (wholeWord.test(value) ? WHOLE_WORD_BONUS : 0);
      tokenField = field;
    }
    if (tokenBest < CATEGORY_WEIGHT && categoryIds.some((id) => categoryIdsByToken?.get(token)?.has(id))) {
      tokenBest = CATEGORY_WEIGHT;
      tokenField = "category";
    }
    if (tokenBest < YEAR_WEIGHT && parsed.years.includes(Number(token)) && Number(product.publicationYear) === Number(token)) {
      tokenBest = YEAR_WEIGHT;
      tokenField = "year";
    }
    if (tokenBest > 0) {
      matched += 1;
      score += tokenBest;
      if (tokenBest > bestWeight) {
        bestWeight = tokenBest;
        matchedOn = tokenField;
      }
    }
  }

  if (parsed.tokens.length > 0) score += (matched / parsed.tokens.length) * 100;

  return { score, matched, matchedOn };
};

/** Best match first; equal scores fall back to the popularity order the catalogue already uses. */
export const compareRanked = (a, b) =>
  b.score - a.score ||
  (b.product.bestseller ? 1 : 0) - (a.product.bestseller ? 1 : 0) ||
  (b.product.viewCount || 0) - (a.product.viewCount || 0) ||
  new Date(b.product.createdAt || 0) - new Date(a.product.createdAt || 0);

/** Fewest query words a partial-pass result must match: at least half, and never just one. */
export const partialMatchThreshold = (parsed) => Math.max(2, Math.ceil(parsed.tokens.length / 2));

// ---------------------------------------------------------------------------
// Typo tolerance

export const levenshtein = (a = "", b = "", ceiling = Infinity) => {
  if (Math.abs(a.length - b.length) > ceiling) return ceiling + 1;
  if (!a) return b.length;
  if (!b) return a.length;
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    let rowMin = row[0];
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = a[i - 1] === b[j - 1] ? previous : Math.min(row[j - 1] + 1, previous + 1, row[j] + 1);
      previous = current;
      if (row[j] < rowMin) rowMin = row[j];
    }
    if (rowMin > ceiling) return ceiling + 1;
  }
  return row[b.length];
};

/** Edits a word of this length may be off by and still count: none for short words, where one edit is a different word. */
export const allowedTypos = (token) => (token.length <= 3 ? 0 : token.length <= 6 ? 1 : 2);

/**
 * Typo-tolerant match against the identifying fields (title, author,
 * publisher, category). EVERY query word must land within its allowance of
 * some word there; returns the summed distance, or null for no match.
 *
 * Numbers are left out: a typo in an ISBN or a year is not a near miss, it is
 * a different book.
 */
export const fuzzyMatch = (parsed, product = {}) => {
  const tokens = parsed.tokens.filter((token) => !/^\d+$/.test(token));
  if (tokens.length === 0) return null;
  const words = [
    ...new Set(
      toWords(
        [product.name, product.author, product.publisher, product.brand, product.category_id?.name]
          .filter(Boolean)
          .join(" "),
      ),
    ),
  ];
  if (words.length === 0) return null;

  let total = 0;
  for (const token of tokens) {
    const allowance = allowedTypos(token);
    let best = Infinity;
    for (const word of words) {
      const distance = levenshtein(token, word, allowance);
      if (distance < best) best = distance;
      if (best === 0) break;
    }
    if (best > allowance) return null;
    total += best;
  }
  return total;
};

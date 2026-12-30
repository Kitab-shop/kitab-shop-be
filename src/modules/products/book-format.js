/**
 * Book formats (bindings), stored in a product's `size` field.
 *
 * Suppliers and publishers write the same binding many ways — "Paper Back",
 * "PB", "Trade Paperback", "HARD BACK", "HC". The product page shows the
 * stored label as the Format choice, so it is cleaned to one of two words.
 * Anything else (Board Book, Box Set, a real size label) is kept as typed.
 */
const PAPERBACK =
  /\b(paper\s*back|paperback|paperpack|paerback|soft\s*cover|softcover|soft\s*back|softbound|trade\s*paperback|trade\s*pbk|trade\s*paper|tpb|pbk|pb|b\/pb|b\/paperback|dpb|perfect\s*bound|perfect\s*binding|paper\s*bound|cent(er|re)\s*pin)\b/i;
const HARDCOVER =
  /\b(hard\s*back|hardback|hard\s*cover|hardcover|hard\s*bound|hardbound|hb|hc|case\s*bound|library\s*binding)\b/i;
const NOT_A_SINGLE_BINDING = /\b(box(ed)?\s*set|boxset|pack\s*of|set\s*of|board\s*book|bath\s*book|cloth\s*book)\b/i;

export const normalizeBookFormat = (value) => {
  const text = String(value ?? "").trim();
  if (!text || NOT_A_SINGLE_BINDING.test(text)) return text;
  const hard = HARDCOVER.test(text);
  const paper = PAPERBACK.test(text);
  if (hard && !paper) return "Hardcover";
  if (paper && !hard) return "Paperback";
  return text;
};

/** A comma-separated format list ("PB, Hard Back"), each entry cleaned, duplicates dropped. */
export const normalizeFormatList = (value) => {
  if (value === undefined || value === null) return value;
  const seen = new Set();
  return String(value)
    .split(",")
    .map((entry) => normalizeBookFormat(entry))
    .filter((entry) => entry && !seen.has(entry.toLowerCase()) && seen.add(entry.toLowerCase()))
    .join(", ");
};

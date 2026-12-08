import mongoose from "mongoose";

// A book has one main category (category_id) and may also be listed under more
// (extra_category_ids). These helpers are the one place that knows both fields.

const idOf = (value) => String(value?._id ?? value ?? "").trim();

/** Mongo filter: books whose main category is one of `ids`, or that are also listed under one. */
export const inCategory = (ids) => {
  const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(idOf).filter(Boolean))];
  if (list.length === 1) return { $or: [{ category_id: list[0] }, { extra_category_ids: list[0] }] };
  return { $or: [{ category_id: { $in: list } }, { extra_category_ids: { $in: list } }] };
};

/** Every category id a product is listed under, main first. */
export const productCategoryIds = (product = {}) => [
  ...new Set([product.category_id, ...(product.extra_category_ids || [])].map(idOf).filter(Boolean)),
];

/**
 * Reads extra categories as a form, JSON body or sheet sends them: an array, a JSON
 * array string (multipart forms), or ids separated by "|" or ",". Returns the ids
 * without the main category and without repeats, and any value that is not an id.
 */
export const parseExtraCategoryIds = (value, mainId) => {
  let list = value;
  if (typeof list === "string") {
    const text = list.trim();
    if (text.startsWith("[")) {
      try {
        list = JSON.parse(text);
      } catch {
        list = [text];
      }
    } else {
      list = text ? text.split(/[|,]/) : [];
    }
  }
  if (!Array.isArray(list)) list = list == null ? [] : [list];
  const main = idOf(mainId);
  const ids = [];
  const invalid = [];
  for (const raw of list) {
    const id = idOf(raw);
    if (!id) continue;
    if (!mongoose.Types.ObjectId.isValid(id)) invalid.push(id);
    else if (id !== main && !ids.includes(id)) ids.push(id);
  }
  return { ids, invalid };
};

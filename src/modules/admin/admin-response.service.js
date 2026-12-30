import mongoose from "mongoose";
import { normalizeFormatList } from "../products/book-format.js";
import Order from "../orders/Order.model.js";
import { EXCLUDE_AWAITING_PAYMENT } from "../orders/order-visibility.js";
import UserAuthentication from "../../model/User.model.js";
import UserProfile from "../profiles/UserProfile.model.js";
import {
  ADMIN_ROLES,
  getPrimaryRole,
  getUserPermissions,
  normalizeRoles,
} from "../../config/admin-permissions.config.js";

export const escapeCsv = (value) => {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// Every CSV starts with a UTF-8 byte-order mark. Without it, Excel on Windows
// opens the file in the local code page and shows Devanagari names and the ₹
// sign as junk; an admin who then saves and re-imports writes that junk back
// over the real text. Google Sheets, LibreOffice and the bulk importer all
// ignore the mark.
export const CSV_BOM = "﻿";

export const sendCsv = (res, filename, rows) => {
  const csv = CSV_BOM + rows.map((row) => row.map(escapeCsv).join(",")).join("\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  return res.status(200).send(csv);
};

export const buildLast7Days = () => {
  const days = [];

  for (let i = 6; i >= 0; i -= 1) {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - i);

    days.push({
      key: date.toISOString().slice(0, 10),
      day: date.toLocaleDateString("en-IN", { weekday: "short" }),
    });
  }

  return days;
};

const formatUserProfile = (profile) => {
  if (!profile) return null;

  return {
    fullName: profile.fullName || "",
    firstName: profile.firstName || "",
    lastName: profile.lastName || "",
    phoneNumber: profile.phoneNumber || "",
    city: profile.address?.city || "",
    state: profile.address?.state || "",
  };
};

export const formatAdminUser = ({ user, profile, ordersCount = 0 }) => ({
  _id: user._id,
  id: user._id,
  email: user.email,
  role: getPrimaryRole(user),
  roles: normalizeRoles(user),
  permissions: Array.isArray(user.permissions) ? user.permissions : [],
  effectivePermissions: getUserPermissions(user),
  isVerified: Boolean(user.isVerified),
  isActive: user.isActive !== false && user.isBlocked !== true,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
  ordersCount,
  walletBalance: profile?.walletBalance || 0,
  totalReferrals: profile?.totalReferrals || 0,
  referralCode: profile?.referralCode || "",
  profile: formatUserProfile(profile),
});

export const setUserActiveStatus = async ({ id, isActive, adminId }) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    const error = new Error("Invalid user id");
    error.statusCode = 400;
    throw error;
  }

  if (String(id) === String(adminId)) {
    const error = new Error("You cannot change your own account status");
    error.statusCode = 403;
    throw error;
  }

  const user = await UserAuthentication.findById(id).select("-password -Resettoken");

  if (!user) {
    const error = new Error("User not found");
    error.statusCode = 404;
    throw error;
  }

  if (normalizeRoles(user).some((role) => ADMIN_ROLES.includes(role))) {
    const error = new Error("Admin accounts cannot be blocked");
    error.statusCode = 403;
    throw error;
  }

  user.isActive = isActive;
  user.isBlocked = !isActive;
  user.blockedAt = isActive ? null : new Date();
  await user.save();

  const [profile, ordersCount] = await Promise.all([
    UserProfile.findOne({ userid: user._id }),
    // Excludes abandoned prepaid checkouts — this count is shown to admins as
    // "orders placed" on a customer's profile.
    Order.countDocuments({ user: user._id, ...EXCLUDE_AWAITING_PAYMENT }),
  ]);

  return formatAdminUser({ user, profile, ordersCount });
};

// Every CSV cell arrives as text, so Boolean() made the "false" that Export
// Products writes into true — re-importing an export turned every product into
// a bestseller. Only an explicit yes counts.
export const parseBulkBoolean = (value) =>
  value === true || /^(true|yes|y|1)$/i.test(String(value ?? "").trim());

// The storefront's CSP allows images from any https: host; a plain http: link
// is force-upgraded by the browser and usually fails, so it is refused at
// import time instead of becoming a broken cover. /uploads/ is our own storage.
export const isAcceptableImageUrl = (value) =>
  /^https:\/\/\S+$/i.test(String(value || "")) || String(value || "").startsWith("/uploads/");

// Spreadsheet headers are typed by people: "Price", "Category ID", "Publication
// Year", "_id". Each header is reduced to lower-case letters and digits and
// looked up here, so any of those spellings lands on the field the importer
// reads. A header that matches nothing is passed through unchanged.
// Keep in step with BULK_COLUMN_ALIASES in the admin page
// (kitab-shop-fe/src/features/admin-operations/adminOperations.helpers.js).
const BULK_COLUMN_ALIASES = {
  id: "id",
  productid: "id",
  name: "name",
  description: "description",
  price: "price",
  mrp: "mrp",
  categoryid: "category_id",
  category: "category_id",
  extracategories: "extra_categories",
  extracategory: "extra_categories",
  extracategoryids: "extra_categories",
  alsoin: "extra_categories",
  othercategories: "extra_categories",
  morecategories: "extra_categories",
  brand: "brand",
  author: "author",
  authorbio: "authorBio",
  publisher: "publisher",
  isbn: "isbn",
  language: "language",
  pages: "pages",
  edition: "edition",
  publicationyear: "publicationYear",
  stock: "stock",
  producthightlight: "producthightlight",
  producthighlight: "producthightlight",
  highlight: "producthightlight",
  image: "image",
  images: "images",
  gallery: "images",
  galleryimages: "images",
  size: "size",
  format: "size",
  binding: "size",
  bindingtype: "size",
  bestseller: "bestseller",
  createdat: "createdAt",
};

export const canonicalBulkColumn = (header) =>
  BULK_COLUMN_ALIASES[String(header ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")] || String(header ?? "").trim();

/**
 * Renames a row's keys to the importer's column names. When two headers map to
 * the same column ("category" and "category_id"), the first filled-in one wins,
 * so an empty duplicate column cannot blank out a real value.
 */
export const canonicalizeBulkRow = (item = {}) => {
  const row = {};
  for (const [key, value] of Object.entries(item || {})) {
    const column = canonicalBulkColumn(key);
    const filled = String(value ?? "").trim() !== "";
    if (!(column in row) || (filled && String(row[column] ?? "").trim() === "")) row[column] = value;
  }
  return row;
};

/**
 * A number typed the way a person, or Excel's currency format, writes it:
 * "₹1,299", "Rs. 499", "1,00,000", " 25 ". Blank is NaN, never 0 — a blank
 * price used to become a free book.
 */
export const parseBulkNumber = (value) => {
  if (typeof value === "number") return value;
  const text = String(value ?? "")
    .trim()
    .replace(/^(₹|rs\.?|inr)\s*/i, "")
    .replace(/[,\s]/g, "");
  return text === "" ? Number.NaN : Number(text);
};

// The gallery column lists extra pictures after the cover. Separated by "|" or
// a line break, never a comma: picture links (Cloudinary's w_400,h_600 and the
// like) contain commas.
export const MAX_BULK_GALLERY_IMAGES = 10;

export const parseImageCellList = (value) => {
  const items = Array.isArray(value) ? value : String(value ?? "").split(/[|\r\n]+/);
  return [...new Set(items.map((item) => String(item ?? "").trim()).filter(Boolean))];
};

// The extra-categories column: names or ids separated by "|" or a line break —
// not commas, which category names contain ("Dermatology, Venereology and Leprosy").
// "none" or "-" alone means no extra categories (clears them on an update row).
export const CLEAR_EXTRA_CATEGORIES = new Set(["none", "-"]);

/**
 * Extra category ids for a sheet cell, without the main category; null when a
 * name or id matches no category (the row is refused rather than half applied).
 */
export const resolveExtraCategoryCell = (value, categoryIdByName = new Map(), mainId = "") => {
  const cells = parseImageCellList(value);
  if (cells.length === 1 && CLEAR_EXTRA_CATEGORIES.has(cells[0].toLowerCase())) return [];
  const ids = [];
  for (const cell of cells) {
    const id = mongoose.Types.ObjectId.isValid(cell) ? cell : categoryIdByName.get(cell.toLowerCase());
    if (!id) return null;
    if (String(id) !== String(mainId) && !ids.includes(String(id))) ids.push(String(id));
  }
  return ids;
};

// Bulk-import CSVs are filled in by non-technical admins who have no way to
// look up a category's raw Mongo ObjectId, so a plain category name (matched
// case-insensitively against categoryIdByName) is accepted alongside an id.
export const normalizeBulkProduct = (item = {}, categoryIdByName = new Map()) => {
  // "category" (not "category_id") is what Export Products actually emits —
  // accepted here too so an admin who exports, edits, and re-imports a CSV
  // doesn't have every row fail just because of the column name.
  const rawCategory = String(item.category_id || item.categoryId || item.category || "").trim();
  const category_id = mongoose.Types.ObjectId.isValid(rawCategory)
    ? rawCategory
    : categoryIdByName.get(rawCategory.toLowerCase()) || "";

  const price = parseBulkNumber(item.price);
  const image = String(item.image || "").trim();

  return {
    name: String(item.name || "").trim(),
    description: String(item.description || "").trim(),
    price,
    mrp: String(item.mrp ?? "").trim() === "" ? price : parseBulkNumber(item.mrp),
    category_id,
    extra_category_ids: resolveExtraCategoryCell(item.extra_categories, categoryIdByName, category_id),
    size: normalizeFormatList(String(item.size || "").trim()) || "Standard",
    brand: String(item.brand || "").trim() || String(item.publisher || "").trim(),
    stock: String(item.stock ?? "").trim() === "" ? 0 : parseBulkNumber(item.stock),
    producthightlight: String(item.producthightlight || item.highlight || "").trim(),
    image,
    // The cover leads the gallery, as mergePrimaryImage arranges it for a
    // product created through the form.
    images: [image, ...parseImageCellList(item.images).filter((extra) => extra !== image)].filter(Boolean),
    public_id: item.public_id || "",
    bestseller: parseBulkBoolean(item.bestseller),
    // Book columns — all optional; the Product model mirrors publisher into
    // brand when brand is blank, and normalization here keeps that possible
    // by defaulting brand from publisher for CSV rows too.
    author: String(item.author || "").trim(),
    // The bulk template and its field guide have always listed authorBio, but
    // it was never read here — every imported bio was silently discarded while
    // the UI said the column was supported.
    authorBio: String(item.authorBio || item.authorbio || "").trim(),
    publisher: String(item.publisher || "").trim(),
    isbn: String(item.isbn || "").trim(),
    language: String(item.language || "").trim() || "English",
    pages: Math.max(0, parseBulkNumber(item.pages) || 0),
    edition: String(item.edition || "").trim(),
    publicationYear: Number.isFinite(parseBulkNumber(item.publicationYear))
      ? parseBulkNumber(item.publicationYear)
      : null,
  };
};

export const dateRange = (query = {}) => {
  const from = query.from ? new Date(query.from) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const to = query.to ? new Date(query.to) : new Date();
  // A bare "YYYY-MM-DD" (what <input type="date"> sends) parses as UTC
  // midnight, which is already several hours into the day in IST — without
  // this, orders placed early that morning fall outside the range on both
  // ends.
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(query.from || ""))) from.setHours(0, 0, 0, 0);
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(query.to || ""))) to.setHours(23, 59, 59, 999);
  return { from, to };
};

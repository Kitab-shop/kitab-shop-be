/**
 * A book can be listed under more than one category: category_id is its main one and
 * extra_category_ids the rest. Everything that answers "which books are in category X"
 * must count both — the category page, the search filter, category coupons and the
 * coupon list — and the bulk sheet must read, write and update the extra ones.
 *
 * Run with `node test/regression/extra-categories.regression.mjs` (or `npm test`).
 */
process.env.NOTIFICATIONS_ENABLED = "false";
process.env.SHIPROCKET_ENABLED = "false";
process.env.BULK_IMPORT_COPY_LINKS = "false";

import mongoose from "mongoose";
import { connect, createSuite, marker, productFixture } from "./helpers.mjs";

const { ok, section, finish } = createSuite("extra-categories");
await connect();

const Category = (await import("../../src/modules/categories/Category.model.js")).default;
const ProductModel = (await import("../../src/modules/products/Product.model.js")).default;
const CouponModel = (await import("../../src/modules/coupons/coupon.model.js")).default;
const { GetProductsByCategory, SearchProducts } = await import("../../src/modules/products/product.controller.js");
const { GetAvailableCoupons } = await import("../../src/modules/coupons/coupon.controller.js");
const { calculateCouponDiscount } = await import("../../src/modules/coupons/coupon.service.js");
const { BulkImportProducts, ExportProducts } = await import("../../src/modules/admin/admin.controller.js");

const MARKER = marker("extracat");
const COUPON = MARKER.toUpperCase().replace(/[^A-Z0-9]/g, "");
const userId = new mongoose.Types.ObjectId();
const trash = { categories: [], products: [], coupons: [] };

const call = async (handler, req) => {
  let status = 200;
  let body;
  let sent = "";
  const res = {
    status(code) { status = code; return this; },
    json(data) { body = data; return this; },
    type() { return this; },
    setHeader() { return this; },
    send(data) { sent = data; return this; },
  };
  await handler({ headers: {}, user: { id: String(new mongoose.Types.ObjectId()) }, params: {}, query: {}, body: {}, ...req }, res);
  return { status, body, sent: String(sent) };
};

try {
  const [academic, pediatrics, nursing] = await Category.create(
    ["Academic", "Pediatrics", "Nursing"].map((name) => ({ name: `${MARKER} ${name}`, tagline: "fixture", image: "fixture.png" })),
  );
  trash.categories.push(academic._id, pediatrics._id, nursing._id);

  const both = await ProductModel.create(
    productFixture(`${MARKER} Textbook of Pediatrics`, { category_id: academic._id, extra_category_ids: [pediatrics._id] }),
  );
  const onlyAcademic = await ProductModel.create(productFixture(`${MARKER} Anatomy Notes`, { category_id: academic._id }));
  trash.products.push(both._id, onlyAcademic._id);

  section("category pages");
  const ids = async (categoryId) =>
    ((await call(GetProductsByCategory, { params: { categoryId: String(categoryId) } })).body.products || []).map((p) => String(p._id));
  const inAcademic = await ids(academic._id);
  const inPediatrics = await ids(pediatrics._id);
  ok("the main category lists both books", inAcademic.includes(String(both._id)) && inAcademic.includes(String(onlyAcademic._id)));
  ok("the extra category lists the book filed under it too", inPediatrics.includes(String(both._id)));
  ok("the extra category does not list books outside it", !inPediatrics.includes(String(onlyAcademic._id)));

  section("search filter");
  const search = async (q, categoryId) =>
    ((await call(SearchProducts, { query: { q, categoryId: String(categoryId), limit: "50" } })).body?.data || []).map((p) => String(p._id));
  ok("filtering search by the extra category finds the book", (await search(MARKER, pediatrics._id)).includes(String(both._id)));
  ok("…and only that book", !(await search(MARKER, pediatrics._id)).includes(String(onlyAcademic._id)));

  section("category coupons");
  const coupon = await CouponModel.create({
    couponId: COUPON, targetType: "category", category_id: pediatrics._id, discountType: "percentage", discountValue: 10,
    startDate: new Date(Date.now() - 86400000), expireDate: new Date(Date.now() + 86400000), maxLimit: 1, isActive: true,
  });
  trash.coupons.push(coupon._id);
  const discount = await calculateCouponDiscount({ couponId: COUPON, userId, items: [{ product: String(both._id), quantity: 1 }] });
  ok("a coupon for the extra category applies to the book", discount.discount === 50, `discount=${discount.discount}`);
  let refused = false;
  try {
    await calculateCouponDiscount({ couponId: COUPON, userId, items: [{ product: String(onlyAcademic._id), quantity: 1 }] });
  } catch {
    refused = true;
  }
  ok("…and not to a book outside the category", refused);
  const listed = (await call(GetAvailableCoupons, { user: { id: String(userId) }, query: { productIds: String(both._id) } })).body?.data || [];
  ok("the coupon list offers it for a cart with the book", listed.some((c) => String(c.couponId).toUpperCase() === COUPON));

  section("bulk sheet");
  const row = {
    name: `${MARKER} Pediatric Nursing`, description: "fixture", price: "300", category: academic.name,
    extra_categories: `${pediatrics.name} | ${nursing.name} | ${academic.name}`, brand: "Fixture", stock: "2",
    producthightlight: "fixture", image: "https://example.com/cover.jpg", isbn: `${MARKER}-isbn`,
  };
  const imported = await call(BulkImportProducts, { body: { products: [row] } });
  const saved = await ProductModel.findOne({ name: row.name }).lean();
  if (saved) trash.products.push(saved._id);
  ok("a sheet row with extra categories imports", imported.status === 201, `${imported.status} ${imported.body?.message}`);
  ok(
    "the extra categories are stored, without repeating the main one",
    saved && saved.extra_category_ids.map(String).join() === [pediatrics._id, nursing._id].map(String).join(),
    JSON.stringify(saved?.extra_category_ids),
  );
  const unknown = await call(BulkImportProducts, { body: { products: [{ ...row, name: `${MARKER} x`, extra_categories: "No Such Category" }], dryRun: true } });
  ok("an unknown extra category is refused with the column named", unknown.status === 400 && JSON.stringify(unknown.body).includes("extra_categories"), JSON.stringify(unknown.body?.errors));

  const updated = await call(BulkImportProducts, { body: { products: [{ id: String(saved._id), extra_categories: nursing.name }] } });
  const afterUpdate = await ProductModel.findById(saved._id).lean();
  ok("an update row replaces the extra categories", updated.status < 300 && afterUpdate.extra_category_ids.map(String).join() === String(nursing._id), JSON.stringify(afterUpdate.extra_category_ids));
  await call(BulkImportProducts, { body: { products: [{ id: String(saved._id), extra_categories: "none" }] } });
  ok("\"none\" clears them", (await ProductModel.findById(saved._id).lean()).extra_category_ids.length === 0);
  await call(BulkImportProducts, { body: { products: [{ id: String(saved._id), name: `${MARKER} Pediatric Nursing 2E` }] } });
  ok("a row that leaves the cell out keeps them as they are", (await ProductModel.findById(saved._id).lean()).extra_category_ids.length === 0);

  const exported = await call(ExportProducts, {});
  const line = exported.sent.split(/\r?\n/).find((l) => l.includes(String(both._id))) || "";
  ok("Export writes the extra categories by name", exported.sent.includes("extra_categories") && line.includes(pediatrics.name), line.slice(0, 160));
} finally {
  await ProductModel.deleteMany({ _id: { $in: trash.products } });
  await ProductModel.deleteMany({ name: new RegExp(MARKER) });
  await CouponModel.deleteMany({ _id: { $in: trash.coupons } });
  await Category.deleteMany({ _id: { $in: trash.categories } });
}

const leftovers =
  (await ProductModel.countDocuments({ name: new RegExp(MARKER) })) +
  (await Category.countDocuments({ name: new RegExp(MARKER) })) +
  (await CouponModel.countDocuments({ couponId: COUPON }));
ok("every fixture this suite created is gone", leftovers === 0, `leftovers=${leftovers}`);

const summary = finish();
await mongoose.disconnect();
process.exit(summary.failed > 0 ? 1 : 0);

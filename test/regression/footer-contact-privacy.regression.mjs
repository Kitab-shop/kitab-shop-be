/**
 * The store's phone number and street address were public: every page's footer
 * and the Contact page showed them, and search engines and AI answers quoted
 * them. The owner wants neither public.
 *
 *   - GET /footer/settings (anyone): support email and a city-level location only
 *   - GET /footer/settings/admin: everything, for the footer editor
 *   - GET /footer/customer-contact (signed in): the phone number, only for a
 *     customer with an order that is not cancelled, failed or an unpaid prepaid
 *     checkout — or for an admin
 *   - PUT /footer/settings: a field left out of the body is kept, so an editor
 *     holding the public view can never blank the phone or address
 *
 * FooterSetting is a singleton, so this suite runs in its OWN throwaway database
 * and drops it afterwards — the developer's footer is never touched.
 *
 * Run with `npm run test:footer-contact-privacy` (or `npm test`).
 */
import "./helpers.mjs";
import mongoose from "mongoose";
import { createSuite, isLoopbackMongoUri, mongoUri } from "./helpers.mjs";

const { ok, section, finish } = createSuite("footer-contact-privacy");

const base = mongoUri();
if (!base || !isLoopbackMongoUri(base)) throw new Error("This suite only runs against a local MongoDB.");
const DB = `footer-privacy-${process.pid}`;
await mongoose.connect(base.replace(/\/([^/?]*)(\?|$)/, `/${DB}$2`));
if (mongoose.connection.name !== DB) throw new Error(`refusing: connected to ${mongoose.connection.name}`);

const FooterSetting = (await import("../../src/modules/footer/FooterSetting.model.js")).default;
const OrderModel = (await import("../../src/modules/orders/Order.model.js")).default;
const { GetFooterSettings, GetAdminFooterSettings, GetCustomerContact, UpdateFooterSettings } = await import(
  "../../src/modules/footer/footer.controller.js"
);

const PHONE = "+91 98111 22334";
const ADDRESS = "Rivermoss Books\n143, 3rd Floor, Hari Nagar Ashram,\nNew Delhi 110014";
const MAP = "https://www.google.com/maps/search/?api=1&query=Hari+Nagar+Ashram";

const call = async (handler, { user, body = {} } = {}) => {
  let statusCode = 200;
  let payload;
  const res = {
    status(code) { statusCode = code; return this; },
    json(data) { payload = data; return this; },
  };
  await handler({ user, body, query: {}, params: {}, headers: {}, ip: "127.0.0.1" }, res);
  return { statusCode, body: payload };
};

const customer = (id) => ({ id: String(id), role: "user", roles: ["user"] });
const placeOrder = (user, fields) =>
  OrderModel.collection.insertOne({ user, paymentMethod: "COD", paymentStatus: "Pending", orderStatus: "Pending", ...fields });

try {
  await FooterSetting.create({
    contact: { publicLocation: "New Delhi, India", phone: PHONE, email: "support@rivermossbooks.com", address: ADDRESS, mapUrl: MAP },
  });

  section("1 — the public endpoint carries no phone, street address or map link");
  {
    const response = await call(GetFooterSettings);
    const contact = response.body?.data?.contact || {};
    const raw = JSON.stringify(response.body);
    ok("answers 200", response.statusCode === 200);
    ok("no phone field", !("phone" in contact), JSON.stringify(contact));
    ok("no address field", !("address" in contact));
    ok("no map link field", !("mapUrl" in contact));
    ok("the number appears nowhere in the response", !raw.includes("98111") && !raw.includes("22334"));
    ok("the street appears nowhere in the response", !raw.includes("Hari Nagar") && !raw.includes("110014"));
    ok("the city is public", contact.publicLocation === "New Delhi, India", contact.publicLocation);
    ok("the support email is public", contact.email === "support@rivermossbooks.com");
  }

  section("2 — the admin endpoint carries everything");
  {
    const contact = (await call(GetAdminFooterSettings)).body?.data?.contact || {};
    ok("phone", contact.phone === PHONE);
    ok("address", contact.address === ADDRESS);
    ok("map link", contact.mapUrl === MAP);
    ok("public location", contact.publicLocation === "New Delhi, India");
  }

  section("3 — saving the public view back never blanks the private fields");
  {
    const publicView = (await call(GetFooterSettings)).body.data;
    const saved = await call(UpdateFooterSettings, {
      user: { id: String(new mongoose.Types.ObjectId()) },
      body: { contact: { ...publicView.contact, publicLocation: "Delhi" } },
    });
    const stored = (await FooterSetting.findOne().lean()).contact;
    ok("the save succeeds", saved.statusCode === 200, JSON.stringify(saved.body));
    ok("the edited field changed", stored.publicLocation === "Delhi");
    ok("the phone is kept", stored.phone === PHONE, stored.phone);
    ok("the address is kept", stored.address === ADDRESS);
    ok("the map link is kept", stored.mapUrl === MAP);
    ok("the save answers with the full (admin) contact", saved.body?.data?.contact?.phone === PHONE);

    await call(UpdateFooterSettings, { user: { id: String(new mongoose.Types.ObjectId()) }, body: { contact: { phone: "+91 98111 99999" } } });
    ok("an explicit new phone is stored", (await FooterSetting.findOne().lean()).contact.phone === "+91 98111 99999");
    await FooterSetting.updateOne({}, { $set: { "contact.phone": PHONE, "contact.publicLocation": "New Delhi, India" } });
  }

  section("4 — the phone goes only to customers with a real order");
  {
    const cases = [
      ["no orders", null, false],
      ["only a cancelled order", { orderStatus: "Cancelled" }, false],
      ["only a failed payment", { paymentMethod: "RAZORPAY", paymentStatus: "Failed", orderStatus: "Pending" }, false],
      ["only an unpaid prepaid checkout", { paymentMethod: "RAZORPAY", paymentStatus: "Pending", orderStatus: "Pending" }, false],
      ["a COD order awaiting confirmation", {}, true],
      ["a paid order", { paymentMethod: "RAZORPAY", paymentStatus: "Paid", orderStatus: "Confirmed" }, true],
      ["a delivered order", { orderStatus: "Delivered" }, true],
    ];
    for (const [label, order, expected] of cases) {
      const userId = new mongoose.Types.ObjectId();
      if (order) await placeOrder(userId, order);
      const response = await call(GetCustomerContact, { user: customer(userId) });
      const data = response.body?.data || {};
      ok(
        `${label}: ${expected ? "gets" : "does not get"} the number`,
        data.eligible === expected && data.phone === (expected ? PHONE : ""),
        JSON.stringify(data),
      );
    }

    const someoneElse = new mongoose.Types.ObjectId();
    await placeOrder(someoneElse, { orderStatus: "Delivered" });
    const stranger = await call(GetCustomerContact, { user: customer(new mongoose.Types.ObjectId()) });
    ok("another customer's order does not count", stranger.body?.data?.eligible === false);

    const admin = await call(GetCustomerContact, {
      user: { id: String(new mongoose.Types.ObjectId()), role: "admin", roles: ["admin"] },
    });
    ok("an admin gets the number without an order", admin.body?.data?.phone === PHONE);
  }

  section("5 — a placeholder number is never handed out");
  {
    await FooterSetting.updateOne({}, { $set: { "contact.phone": "+91 98XXX XXXXX" } });
    const userId = new mongoose.Types.ObjectId();
    await placeOrder(userId, { orderStatus: "Delivered" });
    const data = (await call(GetCustomerContact, { user: customer(userId) })).body?.data || {};
    ok("eligible, but no number to show", data.eligible === true && data.phone === "", JSON.stringify(data));
  }
} finally {
  await mongoose.connection.db.dropDatabase();
  const { failed } = finish();
  await mongoose.disconnect();
  process.exit(failed ? 1 : 0);
}

import assert from "node:assert/strict";
import test from "node:test";

import {
  CSV_BOM,
  canonicalizeBulkRow,
  escapeCsv,
  normalizeBulkProduct,
  parseBulkNumber,
  parseImageCellList,
  sendCsv,
} from "../../src/modules/admin/admin-response.service.js";
import { localizeRemoteImages } from "../../src/modules/admin/bulk-images.service.js";
import {
  RemoteImageError,
  fetchRemoteImage,
  isPrivateAddress,
  remoteImageBaseName,
} from "../../src/utils/remote-image.js";

// ─── headers ──────────────────────────────────────────────────────────────

test("headers typed by people land on the importer's columns", () => {
  assert.deepEqual(
    canonicalizeBulkRow({
      Name: "A",
      " Price ": "10",
      "Category ID": "Fiction",
      "Publication Year": "2025",
      _id: "abc",
      "Product Highlight": "Bestseller",
      AuthorBio: "bio",
      Gallery: "a.jpg",
      Unknown: "kept",
    }),
    {
      name: "A",
      price: "10",
      category_id: "Fiction",
      publicationYear: "2025",
      id: "abc",
      producthightlight: "Bestseller",
      authorBio: "bio",
      images: "a.jpg",
      Unknown: "kept",
    },
  );
});

test("an empty duplicate column does not blank out a filled one", () => {
  assert.equal(canonicalizeBulkRow({ category: "Fiction", category_id: "" }).category_id, "Fiction");
  assert.equal(canonicalizeBulkRow({ category: "", category_id: "Poetry" }).category_id, "Poetry");
});

// ─── numbers ──────────────────────────────────────────────────────────────

test("prices written with ₹, Rs and commas are read as numbers", () => {
  assert.equal(parseBulkNumber("₹1,299"), 1299);
  assert.equal(parseBulkNumber("Rs. 499"), 499);
  assert.equal(parseBulkNumber("INR 75.50"), 75.5);
  assert.equal(parseBulkNumber("1,00,000"), 100000);
  assert.equal(parseBulkNumber(" 25 "), 25);
  assert.equal(parseBulkNumber(42), 42);
});

test("a blank or non-numeric cell is NaN, never 0", () => {
  assert.ok(Number.isNaN(parseBulkNumber("")));
  assert.ok(Number.isNaN(parseBulkNumber(undefined)));
  assert.ok(Number.isNaN(parseBulkNumber("free")));
});

test("a blank price on a new row is refused instead of becoming ₹0", () => {
  assert.ok(Number.isNaN(normalizeBulkProduct({ price: "" }).price));
  assert.equal(normalizeBulkProduct({ price: "₹1,299" }).mrp, 1299, "blank mrp follows price");
  assert.equal(normalizeBulkProduct({ price: "10", stock: "" }).stock, 0, "blank stock stays 0");
});

// ─── gallery ──────────────────────────────────────────────────────────────

test("the gallery cell splits on | and line breaks, never on commas", () => {
  assert.deepEqual(parseImageCellList("back.jpg | inside.jpg\nspine.png"), ["back.jpg", "inside.jpg", "spine.png"]);
  assert.deepEqual(
    parseImageCellList("https://res.example.com/w_400,h_600/a.jpg"),
    ["https://res.example.com/w_400,h_600/a.jpg"],
  );
  assert.deepEqual(parseImageCellList("a.jpg | a.jpg | "), ["a.jpg"]);
  assert.deepEqual(parseImageCellList(""), []);
});

test("a new product's gallery starts with its cover, without repeating it", () => {
  assert.deepEqual(
    normalizeBulkProduct({ image: "front.jpg", images: "front.jpg | back.jpg" }).images,
    ["front.jpg", "back.jpg"],
  );
  assert.deepEqual(normalizeBulkProduct({ image: "front.jpg" }).images, ["front.jpg"]);
});

// ─── CSV output ───────────────────────────────────────────────────────────

test("exported CSV starts with the UTF-8 mark Excel needs", () => {
  let sent;
  const res = { setHeader() {}, status() { return this; }, send(body) { sent = body; return this; } };
  sendCsv(res, "x.csv", [["name"], ["अनीता राव"]]);
  assert.ok(sent.startsWith(CSV_BOM));
  assert.equal(sent.slice(1), "name\nअनीता राव");
});

test("a cell holding a carriage return is quoted", () => {
  assert.equal(escapeCsv("a\rb"), '"a\rb"');
});

// ─── downloading linked pictures ──────────────────────────────────────────

test("private, loopback and metadata addresses are not public", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.5", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.ok(isPrivateAddress(address), address);
  }
  for (const address of ["8.8.8.8", "151.101.1.69", "2606:4700::6810:84e5"]) {
    assert.ok(!isPrivateAddress(address), address);
  }
});

const publicDns = async () => [{ address: "93.184.216.34" }];
const reply = (status, { headers = {}, body = "" } = {}) => new Response(status >= 300 && status < 400 ? null : body, { status, headers });

test("a picture is downloaded from a public https link", async () => {
  const buffer = await fetchRemoteImage("https://covers.example.com/a.jpg", {
    resolveHost: publicDns,
    fetchImpl: async () => reply(200, { body: "PICTURE" }),
  });
  assert.equal(buffer.toString(), "PICTURE");
});

test("a link whose host resolves to a private address is refused", async () => {
  await assert.rejects(
    fetchRemoteImage("https://internal.example.com/a.jpg", {
      resolveHost: async () => [{ address: "10.0.0.5" }],
      fetchImpl: async () => assert.fail("must not fetch"),
    }),
    /not point to a public website/,
  );
});

test("a redirect to a private address or to plain http is refused", async () => {
  await assert.rejects(
    fetchRemoteImage("https://covers.example.com/a.jpg", {
      resolveHost: publicDns,
      fetchImpl: async () => reply(302, { headers: { location: "https://169.254.169.254/latest" } }),
    }),
    /not point to a public website/,
  );
  await assert.rejects(
    fetchRemoteImage("https://covers.example.com/a.jpg", {
      resolveHost: publicDns,
      fetchImpl: async () => reply(301, { headers: { location: "http://covers.example.com/a.jpg" } }),
    }),
    /must start with https/,
  );
});

test("an oversized picture is refused, whether or not it declares its size", async () => {
  await assert.rejects(
    fetchRemoteImage("https://covers.example.com/a.jpg", {
      resolveHost: publicDns,
      maxBytes: 4,
      fetchImpl: async () => reply(200, { headers: { "content-length": "999" }, body: "123456789" }),
    }),
    /larger than 10 MB/,
  );
  await assert.rejects(
    fetchRemoteImage("https://covers.example.com/a.jpg", {
      resolveHost: publicDns,
      maxBytes: 4,
      fetchImpl: async () => reply(200, { body: "123456789" }),
    }),
    /larger than 10 MB/,
  );
});

test("an error page is reported with its status", async () => {
  await assert.rejects(
    fetchRemoteImage("https://covers.example.com/a.jpg", {
      resolveHost: publicDns,
      fetchImpl: async () => reply(404),
    }),
    (error) => error instanceof RemoteImageError && /"404"/.test(error.message),
  );
});

test("the stored copy is named after the linked file", () => {
  assert.equal(remoteImageBaseName("https://x.example.com/covers/Rivers%20Daughter.jpg?w=1"), "Rivers Daughter");
  assert.equal(remoteImageBaseName("https://x.example.com/"), "cover");
});

test("links are copied once each; a failing link is reported, not fatal", async () => {
  const fetched = [];
  const { stored, failed } = await localizeRemoteImages(
    ["https://a.example.com/1.jpg", "https://a.example.com/1.jpg", "https://b.example.com/broken.jpg"],
    {
      fetchImage: async (link) => {
        fetched.push(link);
        if (link.includes("broken")) throw new RemoteImageError("the website answered \"404\" instead of sending the picture");
        return Buffer.from("x");
      },
      saveImage: async ({ name }) => ({ image: `/uploads/products/${name}-1.webp` }),
    },
  );
  assert.equal(fetched.filter((link) => link.endsWith("1.jpg")).length, 1);
  assert.equal(stored.get("https://a.example.com/1.jpg"), "/uploads/products/1-1.webp");
  assert.deepEqual(failed, [{ link: "https://b.example.com/broken.jpg", reason: "the website answered \"404\" instead of sending the picture" }]);
});

test("a link that is not a readable picture is reported in plain words", async () => {
  const { failed } = await localizeRemoteImages(["https://a.example.com/page.html"], {
    fetchImage: async () => Buffer.from("<html>"),
    saveImage: async () => { throw new Error("Input buffer contains unsupported image format"); },
  });
  assert.match(failed[0].reason, /not lead to a picture/);
});

test("links not reached within the time budget are reported, not dropped", async () => {
  const { stored, failed } = await localizeRemoteImages(
    ["https://a.example.com/1.jpg", "https://a.example.com/2.jpg"],
    {
      budgetMs: 0,
      fetchImage: async () => assert.fail("no time left to fetch"),
    },
  );
  assert.equal(stored.size, 0);
  assert.equal(failed.length, 2);
  assert.match(failed[0].reason, /not enough time/);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ejs = require("ejs");
const mongoose = require("mongoose");
const Listing = require("../models/listing");
const { isNivasaProperty, publicNivasaListingPipeline } = require("../utils/listingVisibility");
const rows = require("../data/demoProperties.json");
const { parseArgs, target, prepare, seed } = require("../scripts/seed-demo-properties");
const { currencies, formatPrice } = require("../utils/currency");
const { normalizeFilters, buildListingFilter, pageUrl, sortFor } = require("../utils/listingSearch");
const { createCloudinaryAssetManager } = require("../utils/cloudinaryAssets");
const { listingSchema } = require("../schema");
const mongo = require("../utils/mongoTestConfig");
const owner = new mongoose.Types.ObjectId();
const options = parseArgs(["--owner-username=Demo"]);

test("40 distinct approved homes in five balanced regions pass both validators", async () => {
  const docs = await prepare(owner);
  assert.equal(docs.length, 40);
  for (const key of ["demoSeedKey", "city", "title", "description"]) {
    assert.equal(new Set(rows.map(row => row[key])).size, 40);
  }
  const regions = Object.groupBy(rows, row => row.region);
  assert.equal(Object.keys(regions).length, 5);
  for (const group of Object.values(regions)) {
    for (const type of ["sale", "rent"]) assert.equal(group.filter(r => r.listingType === type).length, 4);
  }
  assert.deepEqual(new Set(rows.map(row => row.currency)), new Set(currencies));
  for (const doc of docs) {
    assert.ok(doc.owner.equals(owner) && doc.isDemo && doc.locationApproximate);
    assert.ok(Math.abs(doc.latitude) <= 90 && Math.abs(doc.longitude) <= 180);
    assert.equal(doc.approvalStatus, "approved");
    assert.ok(isNivasaProperty(doc, { ownerExists: doc.owner.equals(owner) }));
    assert.equal(isNivasaProperty(doc, { ownerExists: false }), false);
    const html = await ejs.renderFile(path.join(__dirname, "../views/includes/propertyCard.ejs"),
      { listing: doc, currUser: null, formatPrice });
    assert.match(html, /DEMO PROPERTY — ILLUSTRATIVE ONLY/);
    assert.ok(html.includes(doc.areaUnit === "sqm" ? "m²" : "sq ft"));
  }
});

test("demo detail hides real owner and enquiry form and blocks direct submissions", async t => {
  const listing = { ...rows[0], reviews: [], owner: { username: "private-owner" } };
  const html = await ejs.renderFile(path.join(__dirname, "../views/listings/show.ejs"),
    { listing, layout() {}, isOwner: false, propertyImages: listing.images, currUser: null, formatPrice });
  assert.match(html, /NIVASA Demo Collection/);
  assert.match(html, /DEMO PROPERTY — ILLUSTRATIVE ONLY/);
  assert.doesNotMatch(html, /private-owner|enquiry-form/);
  t.mock.method(Listing, "findOne", () => ({ populate: async () => listing }));
  const error = await require("../controllers/enquiries").create({ params: {} }, {}, err => err);
  assert.equal(error.statusCode, 400);
});

test("every local JPEG has attribution and cleanup only removes managed remote assets", async () => {
  const manifest = fs.readFileSync(path.join(__dirname, "../docs/demo-inventory.md"), "utf8");
  const images = rows.flatMap(row => row.images);
  for (const image of images) {
    const bytes = fs.readFileSync(path.join(__dirname, "../public", image.url));
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
    assert.ok(manifest.includes(path.basename(image.url)));
    assert.ok(manifest.includes("-" + path.basename(image.url, ".jpg") + "/"));
  }
  const deleted = [];
  const manager = createCloudinaryAssetManager({
    cloudName: "demo", listingCollection: { findOne: async () => null },
    cloudinaryClient: { uploader: { destroy: async id => { deleted.push(id); return { result: "ok" }; } } },
  });
  const remote = { url: "https://res.cloudinary.com/demo/image/upload/home.jpg", filename: "home" };
  await manager.cleanupListingImages({ images: [...images, { ...images[0], filename: "local" }], image: remote });
  assert.deepEqual(deleted, ["home"]);
});

test("currency and unit defaults, validation and ISO formatting", () => {
  const legacy = new Listing({ price: 125000 });
  assert.equal(formatPrice(legacy), "₹1,25,000");
  assert.equal(legacy.areaUnit, "sqft");
  for (const currency of currencies) {
    const formatted = formatPrice({ currency, price: 123 });
    if (currency !== "INR") assert.ok(formatted.includes(currency));
    const digits = currency === "OMR" ? 3 : ["INR","JPY","CLP"].includes(currency) ? 0 : 2;
    assert.equal(formatted.split(".")[1]?.length || 0, digits);
  }
  assert.ok(listingSchema.extract("listing.currency").validate("BAD").error);
  assert.ok(listingSchema.extract("listing.areaUnit").validate("acre").error);
});

test("price sort and comparisons stay in one currency across pages", () => {
  for (const query of [{ minPrice: "25" }, { maxPrice: "100" }, { sort: "price_desc" }, { sort: "price_asc" }]) {
    assert.throws(() => normalizeFilters({ ...query, currency: "" }));
    assert.throws(() => normalizeFilters({ ...query, currency: "BAD" }));
    const filters = normalizeFilters({ ...query, currency: "USD", minArea: 5, areaUnit: "sqm" });
    const clauses = buildListingFilter(filters).$and;
    assert.ok(clauses.some(c => c.currency === "USD"));
    assert.ok(clauses.some(c => c.areaUnit === "sqm"));
    if (query.sort) assert.ok(sortFor(filters.sort).price);
    assert.match(pageUrl(filters, 2), /currency=USD/);
    assert.equal(normalizeFilters(query).currency, "INR");
  }
});

test("CLI fails closed and requires an explicit owner and apply flag", () => {
  assert.equal(options.apply, false);
  assert.equal(parseArgs(["--owner-username=Demo", "--apply"]).apply, true);
  for (const args of [[], ["--apply"], ["--owner-username="], ["--owner-username=x", "--reset"],
    ["--owner-username=x", "--dry-run", "--apply"]]) assert.throws(() => parseArgs(args));
  for (const name of ["other", "nivasa_test2", "nivasa_test/other", ""]) {
    assert.throws(() => target({ MONGODB_TEST_URI: "mongodb://localhost/" + name }));
  }
  assert.throws(() => target({}));
});

function fixture(t) {
  const db = { name: "nivasa_test" };
  const real = Object.freeze({ title: "Existing" });
  const records = [real];
  let indexes = 0;
  class Fixture extends Listing {}
  Object.defineProperty(Fixture, "db", { value: db });
  Object.defineProperty(Fixture, "collection", { value: {
    find: () => ({ toArray: async () => records.slice(1) }),
    createIndex: async (_, config) => { assert.ok(config.unique); indexes++; },
  } });
  t.mock.method(Fixture.prototype, "save", async function () { records.push(this.toObject()); });
  const models = { ListingModel: Fixture, UserModel: { db, collection: {
    findOne: async q => q.username === "Demo" && q.role === "user" ? { _id: owner } : null,
  } } };
  return { models, records, real, Fixture, indexCount: () => indexes };
}

test("preview counts only new approved demos and preserves existing moderation decisions", async t => {
  const { models, records, real, indexCount } = fixture(t);
  await assert.rejects(seed(models, { username: "missing" }), /non-admin/);
  assert.deepEqual(await seed(models, options), {
    mode: "dry-run", valid: 40, wouldInsert: 40, wouldInsertApproved: 40, inserted: 0, skippedExisting: 0,
  });
  assert.equal(records.length, 1);
  const edited = Object.freeze({ ...rows[0], owner, title: "Manual edit", approvalStatus: "rejected" });
  records.push(edited);
  assert.deepEqual(await seed(models, options), {
    mode: "dry-run", valid: 40, wouldInsert: 39, wouldInsertApproved: 39, inserted: 0, skippedExisting: 1,
  });
  assert.deepEqual(records, [real, edited]);
  records.push(...rows.slice(1).map(row => Object.freeze({ ...row, owner })));
  assert.deepEqual(await seed(models, options), {
    mode: "dry-run", valid: 40, wouldInsert: 0, wouldInsertApproved: 0, inserted: 0, skippedExisting: 40,
  });
  assert.equal(indexCount(), 0);
  assert.equal(records.length, 41);
  assert.equal(records[0], real);
  assert.equal(records[1], edited);
});

test("in-memory apply preserves real and edited records across repeat imports", async t => {
  const { models, records, real, Fixture } = fixture(t);
  assert.equal((await seed(models, { ...options, apply: true })).inserted, 40);
  assert.ok(records.slice(1).every(doc => doc.isDemo && doc.approvalStatus === "approved"));
  records[1].title = "Manual edit";
  records[1].approvalStatus = "rejected";
  const again = await seed(models, { ...options, apply: true });
  assert.equal(again.inserted, 0);
  assert.equal(again.skippedExisting, 40);
  assert.equal(records[1].title, "Manual edit");
  assert.equal(records[1].approvalStatus, "rejected");
  assert.equal(records[0], real);
  // A concurrent writer wins the last insert after the initial read.
  const winner = records.pop();
  Fixture.collection.findOne = async query => query.demoSeedKey === winner.demoSeedKey ? winner : null;
  Fixture.prototype.save = async function () { throw Object.assign(new Error("Duplicate"), { code: 11000 }); };
  const raced = await seed(models, { ...options, apply: true });
  assert.equal(raced.skippedExisting, 40);
  assert.equal(raced.inserted, 0);
  records[1].isDemo = false;
  await assert.rejects(seed(models, { ...options, apply: true }), /conflict/);
});

const uri = mongo.getTestMongoUri();
test("isolated database preview leaves listings and indexes untouched", { skip: !uri }, async t => {
  const connection = mongoose.createConnection();
  const cleanup = mongo.registerMongoTestCleanup(t, { connection });
  await connection.openUri(uri, { ...mongo.MONGO_TEST_CONNECTION_OPTIONS, autoIndex: false, autoCreate: false });
  const users = await mongo.createTemporaryCollection(connection.db, "t_demo_users", cleanup);
  const listings = await mongo.createTemporaryCollection(connection.db, "t_demo_listings", cleanup);
  const UserModel = connection.model("User", require("../models/user").schema, users.name);
  const ListingModel = connection.model("Listing", Listing.schema, listings.name);
  await users.collection.insertOne({ username: options.username, role: "admin" });
  await assert.rejects(seed({ UserModel, ListingModel }, options), /non-admin/);
  await users.collection.insertOne({ _id: owner, username: "Eligible", role: "user" });
  const report = await seed({ UserModel, ListingModel }, { username: "Eligible" });
  assert.equal(report.wouldInsert, 40);
  assert.equal(report.wouldInsertApproved, 40);
  // Run the real search stages against transient documents without inserting listings.
  const docs = await prepare(owner, ListingModel);
  const visible = await connection.db.aggregate([
    { $documents: { $literal: docs.map(doc => doc.toObject()) } },
    ...publicNivasaListingPipeline({}, users.name),
    { $count: "total" },
  ]).toArray();
  assert.deepEqual(visible, [{ total: 40 }]);
  assert.equal(await listings.collection.countDocuments(), 0);
  assert.equal((await listings.collection.indexes()).length, 1);
});

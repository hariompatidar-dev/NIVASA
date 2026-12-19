const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const mongoose = require("mongoose");
const ejs = require("ejs");
const {
  buildLegacyListingReport,
  runLegacyListingAudit,
} = require("../utils/legacyListingAudit.js");
const {
  getNivasaListingIssues,
  isNivasaProperty,
  publicNivasaListingFilter,
  publicNivasaListingPipeline,
} = require("../utils/listingVisibility.js");

const validProperty = (owner) => ({
  title: "A comfortable city apartment",
  description: "A bright, carefully maintained apartment close to everyday amenities.",
  listingType: "sale",
  propertyType: "Apartment",
  price: 2500000,
  location: "Indiranagar",
  city: "Bengaluru",
  state: "Karnataka",
  country: "India",
  bedrooms: 2,
  bathrooms: 1.5,
  areaSqFt: 900,
  owner,
});

function fakeCollections(records, users) {
  const listingCollection = {
    find: () => ({ toArray: async () => records.map((record) => ({ ...record })) }),
    updateOne: async () => {
      throw new Error("The read-only audit must not update listings.");
    },
    deleteOne: async () => {
      throw new Error("The read-only audit must not delete listings.");
    },
  };
  const userCollection = {
    find: (filter) => ({
      toArray: async () => users.filter((user) =>
        filter._id.$in.some((id) => id.toHexString() === user._id.toHexString()),
      ),
    }),
  };
  return { listingCollection, userCollection };
}

test("legacy audit reports status, required fields, owners and unsafe approval states", () => {
  const validOwner = new mongoose.Types.ObjectId();
  const danglingOwner = new mongoose.Types.ObjectId();
  const records = [
    { _id: "legacy", title: "Coastal stay", description: "A travel rental", price: 1200, location: "Malibu", country: "US", owner: validOwner },
    { _id: "approved-invalid", ...validProperty(danglingOwner), approvalStatus: "approved", city: "", propertyType: "Cabin" },
    { _id: "pending-complete", ...validProperty(validOwner), approvalStatus: "pending" },
    { _id: "approved-complete", ...validProperty(validOwner), approvalStatus: "approved" },
    { _id: "unknown-status", ...validProperty(validOwner), approvalStatus: "published" },
    { _id: "rejected-no-owner", ...validProperty(null), approvalStatus: "rejected" },
  ];
  const report = buildLegacyListingReport(records, new Set([validOwner.toHexString()]));

  assert.equal(report.totalListings, 6);
  assert.deepEqual(report.approvalStatusCounts, { approved: 2, pending: 1, rejected: 1, missing: 1, other: 1 });
  assert.equal(report.missingApprovalStatus, 1);
  assert.equal(report.recordsMissingRequiredFields, 3);
  assert.equal(report.recordsWithMissingOwnerReference, 1);
  assert.equal(report.recordsWithInvalidOwnerReference, 1);
  assert.equal(report.recordsWithUnsafeApprovalState, 2);
  assert.equal(report.recordsPotentiallySuitableForManualReview, 3);
  assert.ok(report.records.find((record) => record.id === "legacy").missingRequiredFields.includes("listingType"));
  assert.equal(report.records.find((record) => record.id === "approved-invalid").unsafeApprovalState, true);
  assert.equal(report.records.find((record) => record.id === "unknown-status").unsafeApprovalState, true);
});

test("legacy audit only reads and preserves existing listing documents and approval status", async () => {
  const owner = new mongoose.Types.ObjectId();
  const records = [
    { _id: new mongoose.Types.ObjectId(), title: "Old trip", owner, approvalStatus: "approved", historicField: { preserved: true } },
    { _id: new mongoose.Types.ObjectId(), title: "Old trip without status", owner, historicField: "unchanged" },
  ];
  const before = JSON.stringify(records);
  const fakes = fakeCollections(records, [{ _id: owner }]);

  const report = await runLegacyListingAudit({
    listingCollection: fakes.listingCollection,
    userCollection: fakes.userCollection,
  });

  assert.equal(report.totalListings, 2);
  assert.equal(JSON.stringify(records), before);
});

test("NIVASA compatibility is independent of approval status", () => {
  const owner = new mongoose.Types.ObjectId();
  const validPending = { ...validProperty(owner), approvalStatus: "pending" };
  const legacy = { title: "Coastal stay", price: 1200, location: "Malibu", owner, approvalStatus: "approved" };

  assert.equal(isNivasaProperty(validPending, { ownerExists: true }), true);
  assert.equal(isNivasaProperty(legacy, { ownerExists: true }), false);
  assert.ok(getNivasaListingIssues(legacy, { ownerExists: true }).includes("listingType"));
});

test("public visibility requires approved NIVASA fields and a real owner", () => {
  const filter = publicNivasaListingFilter();
  assert.ok(filter.$and.some((clause) => clause.approvalStatus === "approved"));
  assert.ok(filter.$and.some((clause) => clause.propertyType));
  assert.ok(filter.$and.some((clause) => clause.owner?.$type === "objectId"));
  assert.equal(publicNivasaListingPipeline().some((stage) => stage.$lookup?.from === "users"), true);
});

test("admin properties template displays protected legacy rows without a delete form", async () => {
  const template = path.join(__dirname, "../views/admin/properties.ejs");
  const html = await ejs.renderFile(template, {
    layout() {},
    csrfToken: "test-token",
    formatPrice: require("../utils/currency").formatPrice,
    requestedStatus: "all",
    listings: [
      {
        _id: "legacy-row",
        title: "Wanderlust record",
        approvalStatus: "approved",
        image: { url: "https://example.test/travel.jpg" },
        owner: null,
        isNivasaCompatible: false,
      },
      {
        _id: "valid-pending-row",
        title: "Pending NIVASA property",
        approvalStatus: "pending",
        propertyType: "Apartment",
        listingType: "sale",
        price: 2500000,
        owner: { username: "owner" },
        isNivasaCompatible: true,
      },
    ],
  });

  assert.match(html, /Wanderlust record/);
  assert.match(html, /Protected legacy record/);
  assert.doesNotMatch(html, /\/admin\/properties\/legacy-row\?_method=DELETE/);
  assert.match(html, /\/admin\/properties\/valid-pending-row\?_method=DELETE/);
});

test("audit CLI rejects the removed apply flags before connecting", () => {
  const script = path.join(__dirname, "../scripts/audit-legacy-listings.js");
  for (const args of [["--apply"], ["--backup-confirmed"], ["--apply", "--backup-confirmed"]]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: path.join(__dirname, ".."),
      encoding: "utf8",
      env: { PATH: process.env.PATH, NODE_ENV: "test" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /read-only; accepts no flags/);
  }
});

test("audit CLI rejects unsafe test database or collection overrides before connecting", () => {
  const script = path.join(__dirname, "../scripts/audit-legacy-listings.js");
  const baseEnvironment = {
    PATH: process.env.PATH,
    NODE_ENV: "test",
    NIVASA_AUDIT_TEST_LISTING_COLLECTION: "t_legacy_audit_0123456789abcdef",
    NIVASA_AUDIT_TEST_USER_COLLECTION: "t_legacy_users_0123456789abcdef",
  };

  const missingUri = spawnSync(process.execPath, [script], {
    cwd: path.join(__dirname, ".."),
    encoding: "utf8",
    env: baseEnvironment,
  });
  assert.equal(missingUri.status, 1);
  assert.match(missingUri.stderr, /MongoDB test URI is required in test mode/);

  const wrongDatabase = spawnSync(process.execPath, [script], {
    cwd: path.join(__dirname, ".."),
    encoding: "utf8",
    env: { ...baseEnvironment, MONGODB_TEST_URI: "mongodb://localhost:27017/other_database" },
  });
  assert.equal(wrongDatabase.status, 1);
  assert.match(wrongDatabase.stderr, /may only use the nivasa_test database/);
  assert.doesNotMatch(wrongDatabase.stderr, /mongodb:\/\//i);

  const invalidCollection = spawnSync(process.execPath, [script], {
    cwd: path.join(__dirname, ".."),
    encoding: "utf8",
    env: {
      ...baseEnvironment,
      MONGODB_TEST_URI: "mongodb://localhost:27017/nivasa_test",
      NIVASA_AUDIT_TEST_LISTING_COLLECTION: "listings",
    },
  });
  assert.equal(invalidCollection.status, 1);
  assert.match(invalidCollection.stderr, /generated temporary collection name/);
});

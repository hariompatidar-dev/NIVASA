const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const {
  publicNivasaListingPipeline,
} = require("../utils/listingVisibility.js");
const { normalizeFilters, buildListingFilter } = require("../utils/listingSearch.js");
const {
  TEST_DATABASE_NAME,
  MONGO_TEST_CONNECTION_OPTIONS,
  getTestMongoUri,
  registerMongoTestCleanup,
  createTemporaryCollection,
} = require("../utils/mongoTestConfig.js");

const testMongoUri = getTestMongoUri();

function approvedProperty(_id, owner, extra = {}) {
  return {
    _id,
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
    owner,
    approvalStatus: "approved",
    ...extra,
  };
}

test("MongoDB public visibility accepts valid optional bathroom counts and excludes malformed or unsafe listings", {
  skip: testMongoUri ? false : "Set MONGODB_TEST_URI to run public visibility integration tests against nivasa_test.",
  timeout: 30000,
}, async (t) => {
  const client = new mongoose.mongo.MongoClient(testMongoUri, MONGO_TEST_CONNECTION_OPTIONS);
  const resources = registerMongoTestCleanup(t, { client });
  try {
    await client.connect();
    const database = client.db();
    assert.equal(database.databaseName, TEST_DATABASE_NAME);
    const listings = await createTemporaryCollection(database, "t_public_listings", resources);
    const users = await createTemporaryCollection(database, "t_public_users", resources);
    const owner = new mongoose.Types.ObjectId();
    const orphanOwner = new mongoose.Types.ObjectId();
    await users.collection.insertOne({ _id: owner, username: "public-filter-test-owner" });

    const validBathroomCounts = [0, 0.5, 1, 1.5, 2];
    const validListings = validBathroomCounts.map((bathrooms) =>
      approvedProperty(`bathrooms-${bathrooms}`, owner, { bathrooms }),
    );
    validListings.push(approvedProperty("bathrooms-missing", owner));

    await listings.collection.insertMany([
      ...validListings,
      approvedProperty("bathrooms-null", owner, { bathrooms: null }),
      approvedProperty("bathrooms-string", owner, { bathrooms: "1.5" }),
      approvedProperty("bathrooms-array", owner, { bathrooms: [1.5] }),
      approvedProperty("bathrooms-quarter", owner, { bathrooms: 1.25 }),
      approvedProperty("bathrooms-negative", owner, { bathrooms: -0.5 }),
      approvedProperty("bathrooms-over-limit", owner, { bathrooms: 100.5 }),
      approvedProperty("pending-listing", owner, { bathrooms: 1.5, approvalStatus: "pending" }),
      approvedProperty("rejected-listing", owner, { bathrooms: 1.5, approvalStatus: "rejected" }),
      approvedProperty("orphan-owner-listing", orphanOwner, { bathrooms: 1.5 }),
      {
        _id: "legacy-wanderlust-record",
        title: "Old travel stay",
        description: "A preserved legacy travel record without NIVASA property fields.",
        price: 1200,
        location: "Malibu",
        owner,
        approvalStatus: "approved",
        bathrooms: 1,
      },
      approvedProperty("non-numeric-required-field", owner, { price: "2500000", bathrooms: 1.5 }),
      approvedProperty("wrong-owner-type", owner, { owner: "owner-id", bathrooms: 1.5 }),
    ]);

    const visible = await listings.collection
      .aggregate(publicNivasaListingPipeline({}, users.name))
      .toArray();
    const visibleIds = visible.map(({ _id }) => _id).sort();
    const expectedVisibleIds = [...validListings.map(({ _id }) => _id)].sort();
    assert.deepEqual(visibleIds, expectedVisibleIds);

    const combinedFilters = buildListingFilter(
      normalizeFilters({
        location: "Indiranagar",
        minPrice: "2500000",
        maxPrice: "2500000",
        bedrooms: "2",
        bathrooms: "1.5",
      }),
    );
    const filtered = await listings.collection
      .aggregate(publicNivasaListingPipeline(combinedFilters, users.name))
      .toArray();
    assert.deepEqual(
      filtered.map(({ _id }) => _id).sort(),
      ["bathrooms-1.5", "bathrooms-2"],
    );
  } finally {
    await resources.cleanup();
  }
});

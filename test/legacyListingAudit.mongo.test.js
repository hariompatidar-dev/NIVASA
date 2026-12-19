const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const mongoose = require("mongoose");
const { snapshotAuditState } = require("../test-support/mongoAuditSnapshot.js");
const {
  TEST_DATABASE_NAME,
  MONGO_TEST_CONNECTION_OPTIONS,
  getTestMongoUri,
  registerMongoTestCleanup,
  createTemporaryCollection,
} = require("../utils/mongoTestConfig.js");

const testMongoUri = getTestMongoUri();

test("CLI audit leaves existing data, collections and indexes unchanged across repeated runs", {
  skip: testMongoUri ? false : "Set MONGODB_TEST_URI to run MongoDB integration tests against nivasa_test.",
  timeout: 45000,
}, async (t) => {
  const client = new mongoose.mongo.MongoClient(testMongoUri, MONGO_TEST_CONNECTION_OPTIONS);
  const resources = registerMongoTestCleanup(t, { client });
  try {
    await client.connect();
    const database = client.db();
    assert.equal(database.databaseName, TEST_DATABASE_NAME);
    const existingCollections = await database.listCollections({}, { nameOnly: true }).toArray();
    assert.ok(existingCollections.some(({ name }) => name === "NIVASA"), "expected existing NIVASA collection");

    const listings = await createTemporaryCollection(database, "t_legacy_audit", resources);
    const users = await createTemporaryCollection(database, "t_legacy_users", resources);
    const { ObjectId } = mongoose.mongo;
    const ownerId = new ObjectId();
    const script = path.join(__dirname, "../scripts/audit-legacy-listings.js");

    await users.collection.insertOne({ _id: ownerId, username: "audit-test-user" });
    await listings.collection.createIndex({ owner: 1 }, { name: "owner_audit_fixture" });
    await listings.collection.insertMany([
      { _id: new ObjectId(), title: "Old trip", owner: ownerId, approvalStatus: "approved", historic: { keep: true } },
      { _id: new ObjectId(), title: "Incomplete approved record", owner: ownerId, approvalStatus: "approved" },
      {
        _id: new ObjectId(),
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
        owner: ownerId,
        approvalStatus: "approved",
      },
    ]);

    const initialState = await snapshotAuditState(database, [listings, users]);

    function runAudit() {
      return spawnSync(process.execPath, [script], {
        cwd: path.join(__dirname, ".."),
        encoding: "utf8",
        timeout: 15000,
        maxBuffer: 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          MONGODB_TEST_URI: testMongoUri,
          NIVASA_AUDIT_TEST_LISTING_COLLECTION: listings.name,
          NIVASA_AUDIT_TEST_USER_COLLECTION: users.name,
        },
      });
    }

    for (let run = 0; run < 2; run += 1) {
      const result = runAudit();
      assert.equal(result.status, 0, result.error?.message || result.stderr);
      const output = JSON.parse(result.stdout);
      assert.equal(output.mode, "read-only");
      assert.equal(output.targetDatabase, TEST_DATABASE_NAME);
      assert.equal(output.audit.totalListings, 3);
      assert.equal(output.audit.recordsWithUnsafeApprovalState, 2);
      assert.deepEqual(await snapshotAuditState(database, [listings, users]), initialState);
    }
  } finally {
    await resources.cleanup();
  }
});

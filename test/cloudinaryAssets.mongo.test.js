const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const listingController = require("../controllers/listings.js");
const {
  markPropertyUploadsComplete,
  createCleanupUploadedAssetsOnError,
  createCloudinaryAssetManager,
} = require("../utils/cloudinaryAssets.js");
const {
  TEST_DATABASE_NAME,
  MONGO_TEST_CONNECTION_OPTIONS,
  getTestMongoUri,
  registerMongoTestCleanup,
  createTemporaryCollection,
} = require("../utils/mongoTestConfig.js");

const testMongoUri = getTestMongoUri();
const cloudName = "nivasa-cleanup-test-cloud";

function cloudImage(publicId) {
  return {
    filename: publicId,
    url: `https://res.cloudinary.com/${cloudName}/image/upload/${publicId}.jpg`,
  };
}

function uploadedFile(publicId) {
  return {
    filename: publicId,
    path: `https://res.cloudinary.com/${cloudName}/image/upload/${publicId}.jpg`,
  };
}

function skipWhenMongoUriIsUnset() {
  return testMongoUri ? false : "Set MONGODB_TEST_URI to run MongoDB integration tests against nivasa_test.";
}

test("MongoDB reference checks cover image arrays and the legacy singular image field", {
  skip: skipWhenMongoUriIsUnset(),
  timeout: 30000,
}, async (t) => {
  const client = new mongoose.mongo.MongoClient(testMongoUri, MONGO_TEST_CONNECTION_OPTIONS);
  const resources = registerMongoTestCleanup(t, { client });
  try {
    await client.connect();
    const database = client.db();
    assert.equal(database.databaseName, TEST_DATABASE_NAME);
    const listings = await createTemporaryCollection(database, "t_cloudinary_refs", resources);
    const cleanup = await createTemporaryCollection(database, "t_cloudinary_cleanup", resources);
    const destroyed = [];
    const manager = createCloudinaryAssetManager({
      listingCollection: listings.collection,
      cleanupCollection: cleanup.collection,
      cloudName,
      cloudinaryClient: {
        config: () => ({ cloud_name: cloudName }),
        uploader: { destroy: async (publicId) => (destroyed.push(publicId), { result: "ok" }) },
      },
      logger() {},
    });

    await listings.collection.insertMany([
      { _id: "array-owner", images: [cloudImage("shared/array")] },
      { _id: "legacy-owner", image: cloudImage("shared/legacy") },
    ]);

    const summary = await manager.cleanupListingImages({
      images: [cloudImage("shared/array"), cloudImage("shared/legacy"), cloudImage("orphan/delete")],
    });

    assert.deepEqual(destroyed, ["orphan/delete"]);
    assert.equal(summary.shared, 2);
    assert.equal(summary.deleted, 1);
  } finally {
    await resources.cleanup();
  }
});

test("MongoDB cleanup ledger persists failures and retries idempotently with reference checks", {
  skip: skipWhenMongoUriIsUnset(),
  timeout: 30000,
}, async (t) => {
  const client = new mongoose.mongo.MongoClient(testMongoUri, MONGO_TEST_CONNECTION_OPTIONS);
  const resources = registerMongoTestCleanup(t, { client });
  try {
    await client.connect();
    const database = client.db();
    assert.equal(database.databaseName, TEST_DATABASE_NAME);
    const listings = await createTemporaryCollection(database, "t_cloudinary_refs", resources);
    const cleanup = await createTemporaryCollection(database, "t_cloudinary_cleanup", resources);
    const publicId = "retry/asset";
    const calls = [];
    let providerFails = true;
    const manager = createCloudinaryAssetManager({
      listingCollection: listings.collection,
      cleanupCollection: cleanup.collection,
      cloudName,
      cloudinaryClient: {
        config: () => ({ cloud_name: cloudName }),
        uploader: {
          destroy: async (id) => {
            calls.push(id);
            if (providerFails) throw new Error("private Cloudinary response");
            return { result: "ok" };
          },
        },
      },
      logger() {},
    });

    const failedCleanup = await manager.cleanupListingImages({ images: [cloudImage(publicId)] });
    assert.equal(failedCleanup.queued, 1);
    const initialRecord = await cleanup.collection.findOne({ _id: publicId });
    assert.equal(initialRecord.attempts, 1);
    assert.equal(initialRecord.lastFailure, "cloudinary-delete-failed");
    assert.ok(initialRecord.createdAt instanceof Date);

    await listings.collection.insertOne({ _id: "shared-reference", image: cloudImage(publicId) });
    providerFails = false;
    const sharedRetry = await manager.retryPendingAssets();
    assert.equal(sharedRetry.shared, 1);
    assert.deepEqual(calls, [publicId]);
    assert.equal((await cleanup.collection.findOne({ _id: publicId })).attempts, 1);

    await listings.collection.deleteOne({ _id: "shared-reference" });
    providerFails = true;
    const failedRetry = await manager.retryPendingAssets();
    assert.equal(failedRetry.failed, 1);
    const retainedRecord = await cleanup.collection.findOne({ _id: publicId });
    assert.equal(retainedRecord.attempts, 2);
    assert.equal(retainedRecord.lastFailure, "cloudinary-delete-failed");
    assert.ok(retainedRecord.lastAttemptAt instanceof Date);
    assert.equal(retainedRecord.createdAt.getTime(), initialRecord.createdAt.getTime());

    providerFails = false;
    const successfulRetry = await manager.retryPendingAssets();
    assert.equal(successfulRetry.deleted, 1);
    assert.equal(await cleanup.collection.findOne({ _id: publicId }), null);
    assert.deepEqual(calls, [publicId, publicId, publicId]);
  } finally {
    await resources.cleanup();
  }
});

test("failed image replacement leaves the persisted old image references unchanged", {
  skip: skipWhenMongoUriIsUnset(),
  timeout: 30000,
}, async (t) => {
  const connection = mongoose.createConnection(testMongoUri, MONGO_TEST_CONNECTION_OPTIONS);
  const resources = registerMongoTestCleanup(t, { connection });
  try {
    await connection.asPromise();
    const database = connection.db;
    assert.equal(database.databaseName, TEST_DATABASE_NAME);
    const listingCollection = await createTemporaryCollection(database, "t_cloudinary_replace", resources);
    const cleanupCollection = await createTemporaryCollection(database, "t_cloudinary_cleanup", resources);
    const TestListing = connection.model("NivasaReplacementTestListing", Listing.schema, listingCollection.name);
    const owner = new mongoose.Types.ObjectId();
    const oldImage = cloudImage("replacement/old");
    const listing = new TestListing({
      title: "A comfortable city apartment",
      description: "A bright, carefully maintained apartment close to everyday amenities.",
      listingType: "sale",
      propertyType: "Apartment",
      price: 2500000,
      location: "Indiranagar",
      city: "Bengaluru",
      state: "Karnataka",
      country: "India",
      owner,
      approvalStatus: "approved",
      images: [oldImage],
      image: oldImage,
    });
    const destroyed = [];
    const manager = createCloudinaryAssetManager({
      listingCollection: TestListing.collection,
      cleanupCollection: database.collection(cleanupCollection.name),
      cloudName,
      cloudinaryClient: {
        config: () => ({ cloud_name: cloudName }),
        uploader: { destroy: async (publicId) => (destroyed.push(publicId), { result: "ok" }) },
      },
      logger() {},
    });
    await listing.save();

    const req = {
      files: [uploadedFile("replacement/new")],
      validatedListing: { price: 0 },
      flash() {},
    };
    let validationError;
    await assert.rejects(
      listingController.updateListing(req, { locals: { authorizedListing: listing }, redirect() {} }),
      (error) => {
        validationError = error;
        return error.name === "ValidationError";
      },
    );

    const persisted = await TestListing.collection.findOne({ _id: listing._id });
    assert.deepEqual(persisted.images, [oldImage]);
    assert.deepEqual(persisted.image, oldImage);

    markPropertyUploadsComplete(req, {}, () => {});
    const cleanupUploadedAssetsOnError = createCleanupUploadedAssetsOnError(manager);
    const forwardedError = await new Promise((resolve) => {
      cleanupUploadedAssetsOnError(validationError, req, {}, resolve);
    });
    assert.equal(forwardedError, validationError);
    assert.deepEqual(destroyed, ["replacement/new"]);
    const afterCleanup = await TestListing.collection.findOne({ _id: listing._id });
    assert.deepEqual(afterCleanup.images, [oldImage]);
    assert.deepEqual(afterCleanup.image, oldImage);
  } finally {
    await resources.cleanup();
  }
});

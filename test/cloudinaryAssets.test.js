process.env.CLOUD_NAME ||= "nivasa-test-cloud";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Readable, Writable, PassThrough } = require("node:stream");
const multer = require("multer");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const Favourite = require("../models/favourite.js");
const User = require("../models/user.js");
const CloudinaryCleanup = require("../models/cloudinaryCleanup.js");
const { cloudinary } = require("../cloudConfig.js");
const { createCloudinaryMulterStorage } = require("../utils/cloudinaryStorage.js");
const listingController = require("../controllers/listings.js");
const adminController = require("../controllers/admin.js");
const { isOwner } = require("../authMiddleware.js");
const {
  createCloudinaryAssetManager,
  createManagedCloudinaryStorage,
  markPropertyUploadsComplete,
  cleanupUploadedAssetsOnError,
} = require("../utils/cloudinaryAssets.js");

function memoryCleanupCollection() {
  const records = new Map();
  return {
    records,
    async updateOne(filter, update, options = {}) {
      let record = records.get(filter._id);
      if (!record && options.upsert) {
        record = { _id: filter._id, ...update.$setOnInsert };
      }
      if (!record) return { matchedCount: 0, modifiedCount: 0 };
      for (const [field, value] of Object.entries(update.$inc || {})) {
        record[field] = (record[field] || 0) + value;
      }
      Object.assign(record, update.$set || {});
      records.set(filter._id, record);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async deleteOne(filter) {
      return { deletedCount: records.delete(filter._id) ? 1 : 0 };
    },
    find(filter = {}) {
      let selected = [...records.values()].filter((record) => {
        if (!Array.isArray(filter.$or)) return true;
        return filter.$or.some((clause) => {
          const condition = clause.nextAttemptAt;
          if (!condition) return false;
          if (condition.$exists === false) return record.nextAttemptAt === undefined;
          if (condition.$lte) return !record.nextAttemptAt || new Date(record.nextAttemptAt) <= condition.$lte;
          return false;
        });
      });
      const cursor = {
        sort() { return cursor; },
        limit(value) { selected = selected.slice(0, value); return cursor; },
        async toArray() { return selected; },
      };
      return cursor;
    },
    async findOne(filter) { return records.get(filter._id) || null; },
  };
}

function withDefaultCloudinaryStubs({
  findOne = async () => null,
  destroy = async () => ({ result: "ok" }),
  ledgerUpdate = async () => ({ acknowledged: true, modifiedCount: 1 }),
}, callback) {
  const originalFindOne = Listing.collection.findOne;
  const originalDestroy = cloudinary.uploader.destroy;
  const originalLedgerUpdate = CloudinaryCleanup.collection.updateOne;
  const originalLedgerDelete = CloudinaryCleanup.collection.deleteOne;
  Listing.collection.findOne = findOne;
  cloudinary.uploader.destroy = destroy;
  CloudinaryCleanup.collection.updateOne = ledgerUpdate;
  CloudinaryCleanup.collection.deleteOne = async () => ({ acknowledged: true, deletedCount: 1 });
  return Promise.resolve()
    .then(callback)
    .finally(() => {
      Listing.collection.findOne = originalFindOne;
      cloudinary.uploader.destroy = originalDestroy;
      CloudinaryCleanup.collection.updateOne = originalLedgerUpdate;
      CloudinaryCleanup.collection.deleteOne = originalLedgerDelete;
    });
}

function uploadedFile(filename) {
  return {
    filename,
    path: `https://res.cloudinary.com/${process.env.CLOUD_NAME}/image/upload/${filename}.jpg`,
  };
}

function cloudImage(filename) {
  return {
    filename,
    url: `https://res.cloudinary.com/${process.env.CLOUD_NAME}/image/upload/${filename}.jpg`,
  };
}

function validListing(imageFields = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    title: "A comfortable city apartment",
    description: "A bright, carefully maintained apartment close to everyday amenities.",
    listingType: "sale",
    propertyType: "Apartment",
    price: 2500000,
    location: "Indiranagar",
    city: "Bengaluru",
    state: "Karnataka",
    country: "India",
    owner: new mongoose.Types.ObjectId(),
    ...imageFields,
  };
}

function publicIdFromFilter(filter) {
  const imagesClause = filter.$or.find((clause) => clause.images?.$elemMatch);
  if (imagesClause) return imagesClause.images.$elemMatch.filename;
  return filter.$or.find((clause) => clause["image.filename"])?.["image.filename"];
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function invokeStorage(storage, req, file) {
  let calls = 0;
  let resolve;
  const completion = new Promise((done) => {
    resolve = done;
  });
  storage._handleFile(req, file, (error, info) => {
    calls += 1;
    resolve({ error, info });
  });
  return { completion, calls: () => calls };
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("collects unique public IDs from multiple and legacy image fields", () => {
  const result = require("../utils/cloudinaryAssets.js").getCloudinaryPublicIds({
    images: [cloudImage("home/a"), cloudImage("home/b"), { url: uploadedFile("missing-id").path }],
    image: cloudImage("home/a"),
  });

  assert.deepEqual(result.publicIds.sort(), ["home/a", "home/b"]);
  assert.equal(result.missingIds, 1);
  const legacy = require("../utils/cloudinaryAssets.js").getCloudinaryPublicIds({
    image: { filename: "listingimage", url: "https://images.unsplash.com/travel.jpg" },
  });
  assert.deepEqual(legacy.publicIds, []);
  assert.equal(legacy.ignoredNonCloudinary, 1);
});

test("deletes multiple unshared Cloudinary assets after checking database references", async () => {
  const checkedIds = [];
  const deletedIds = [];
  const manager = createCloudinaryAssetManager({
    cloudName: process.env.CLOUD_NAME,
    cleanupCollection: memoryCleanupCollection(),
    listingCollection: {
      findOne: async (filter) => {
        const id = publicIdFromFilter(filter);
        checkedIds.push(id);
        return null;
      },
    },
    cloudinaryClient: { uploader: { destroy: async (id) => (deletedIds.push(id), { result: "ok" }) } },
    logger() {},
  });

  const result = await manager.cleanupListingImages({
    images: [cloudImage("home/a"), cloudImage("home/b")],
    image: cloudImage("home/a"),
  });

  assert.deepEqual(new Set(checkedIds), new Set(["home/a", "home/b"]));
  assert.deepEqual(new Set(deletedIds), new Set(["home/a", "home/b"]));
  assert.equal(result.deleted, 2);
});

test("shared references in image arrays and the legacy singular image field are preserved", async () => {
  const destroyed = [];
  const records = [
    { _id: "array-owner", images: [cloudImage("shared/array")] },
    { _id: "legacy-owner", image: cloudImage("shared/legacy") },
  ];
  const manager = createCloudinaryAssetManager({
    cloudName: process.env.CLOUD_NAME,
    cleanupCollection: memoryCleanupCollection(),
    listingCollection: {
      async findOne(filter) {
        const array = filter.$or.find((clause) => clause.images?.$elemMatch)?.images.$elemMatch;
        const singular = filter.$or.find((clause) => clause["image.filename"]);
        const matches = (entry, publicId, urlPatterns) =>
          entry?.filename === publicId && urlPatterns.some((pattern) => pattern.test(entry.url));
        return records.find((record) =>
          (array && record.images?.some((entry) => matches(entry, array.filename, array.url.$in))) ||
          (singular && matches(record.image, singular["image.filename"], singular["image.url"].$in)),
        ) || null;
      },
    },
    cloudinaryClient: { uploader: { destroy: async (id) => (destroyed.push(id), { result: "ok" }) } },
    logger() {},
  });

  const result = await manager.cleanupListingImages({
    images: [cloudImage("shared/array"), cloudImage("shared/legacy"), cloudImage("orphan/image")],
  });

  assert.deepEqual(destroyed, ["orphan/image"]);
  assert.equal(result.shared, 2);
  assert.equal(result.deleted, 1);
});

test("missing IDs are skipped and one Cloudinary failure does not stop other deletions", async () => {
  const attempted = [];
  const cleanupLedger = memoryCleanupCollection();
  const manager = createCloudinaryAssetManager({
    cloudName: process.env.CLOUD_NAME,
    cleanupCollection: cleanupLedger,
    listingCollection: { findOne: async () => null },
    cloudinaryClient: {
      uploader: {
        destroy: async (id) => {
          attempted.push(id);
          if (id === "bad/image") throw new Error("private provider response");
          return { result: "ok" };
        },
      },
    },
    logger() {},
  });

  const result = await manager.cleanupListingImages({
    images: [
      { url: uploadedFile("missing-id").path },
      cloudImage("bad/image"),
      cloudImage("good/image"),
    ],
  });

  assert.deepEqual(new Set(attempted), new Set(["bad/image", "good/image"]));
  assert.equal(result.missingIds, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.deletionFailures, 1);
  assert.equal(result.queued, 1);
  assert.equal(cleanupLedger.records.get("bad/image").attempts, 1);
});

test("a failed reference check preserves the image instead of risking a shared asset", async () => {
  let destroyed = false;
  const logged = [];
  const cleanupLedger = memoryCleanupCollection();
  const manager = createCloudinaryAssetManager({
    cloudName: process.env.CLOUD_NAME,
    cleanupCollection: cleanupLedger,
    listingCollection: { findOne: async () => { throw new Error("private database response"); } },
    cloudinaryClient: { uploader: { destroy: async () => (destroyed = true, { result: "ok" }) } },
    logger: (...args) => logged.push(args),
  });

  const result = await manager.cleanupListingImages({ image: cloudImage("keep/safe") });

  assert.equal(destroyed, false);
  assert.equal(result.referenceCheckFailures, 1);
  assert.equal(result.queued, 1);
  assert.equal(cleanupLedger.records.get("keep/safe").lastFailure, "listing-reference-check-failed");
  assert.equal(logged.length, 1);
  assert.doesNotMatch(JSON.stringify(logged), /private database response|keep\/safe/);
});

test("failed cleanup is durable, skips shared assets on retry, and removes the task after success", async () => {
  const ledger = memoryCleanupCollection();
  let referenced = false;
  let providerFails = true;
  const calls = [];
  const manager = createCloudinaryAssetManager({
    cloudName: process.env.CLOUD_NAME,
    cleanupCollection: ledger,
    listingCollection: { findOne: async () => referenced ? { _id: "other-property" } : null },
    cloudinaryClient: {
      uploader: {
        destroy: async (id) => {
          calls.push(id);
          if (providerFails) throw new Error("private provider response");
          return { result: "ok" };
        },
      },
    },
    logger() {},
  });

  const initial = await manager.cleanupListingImages({ images: [cloudImage("retry/asset")] });
  assert.equal(initial.queued, 1);
  assert.equal(ledger.records.get("retry/asset").attempts, 1);
  assert.ok(ledger.records.get("retry/asset").createdAt instanceof Date);

  referenced = true;
  const skipped = await manager.retryPendingAssets();
  assert.equal(skipped.shared, 1);
  assert.equal(ledger.records.get("retry/asset").attempts, 1);

  referenced = false;
  const failedRetry = await manager.retryPendingAssets();
  assert.equal(failedRetry.failed, 1);
  assert.equal(ledger.records.get("retry/asset").attempts, 2);
  assert.equal(ledger.records.get("retry/asset").lastFailure, "cloudinary-delete-failed");
  assert.ok(ledger.records.get("retry/asset").lastAttemptAt instanceof Date);

  providerFails = false;
  const successfulRetry = await manager.retryPendingAssets();
  assert.equal(successfulRetry.deleted, 1);
  assert.equal(ledger.records.has("retry/asset"), false);
  assert.deepEqual(calls, ["retry/asset", "retry/asset", "retry/asset"]);
});

test("ledger write failure logs the public ID for manual recovery", async () => {
  const logs = [];
  const manager = createCloudinaryAssetManager({
    cloudName: process.env.CLOUD_NAME,
    cleanupCollection: { updateOne: async () => { throw new Error("private database response"); } },
    listingCollection: { findOne: async () => null },
    cloudinaryClient: { uploader: { destroy: async () => { throw new Error("private provider response"); } } },
    logger: (message) => logs.push(message),
  });

  const result = await manager.cleanupListingImages({ images: [cloudImage("manual/recovery")] });

  assert.equal(result.ledgerFailures, 1);
  assert.equal(result.queued, 0);
  assert.ok(logs.some((message) => message.includes("manual/recovery")));
  assert.doesNotMatch(logs.join(" "), /private database response|private provider response/);
});

test("a successful replacement saves new references before cleaning old assets", async () => {
  const events = [];
  const originalSave = async () => events.push("save");
  const listing = {
    _id: new mongoose.Types.ObjectId(),
    images: [cloudImage("old/a"), cloudImage("old/b")],
    image: cloudImage("old/a"),
    save: originalSave,
  };

  await withDefaultCloudinaryStubs(
    {
      findOne: async (filter) => {
        const id = publicIdFromFilter(filter);
        return id === "new/current" ? { _id: listing._id } : null;
      },
      destroy: async (id) => (events.push(`destroy:${id}`), { result: "ok" }),
    },
    async () => {
      const req = {
        files: [uploadedFile("new/current")],
        validatedListing: { title: "Updated property title" },
        flash() {},
      };
      listing.save = async () => {
        events.push("save");
        return listing;
      };
      const res = { locals: { authorizedListing: listing }, redirect() {} };

      await listingController.updateListing(req, res);
    },
  );

  assert.equal(events[0], "save");
  assert.deepEqual(new Set(events.slice(1)), new Set(["destroy:old/a", "destroy:old/b"]));
  assert.equal(listing.images[0].filename, "new/current");
});

test("replacement keeps an unchanged image referenced by the updated property", async () => {
  const destroyed = [];
  const listing = {
    _id: new mongoose.Types.ObjectId(),
    images: [cloudImage("unchanged/image"), cloudImage("old/remove")],
    image: cloudImage("unchanged/image"),
    save: async () => listing,
  };

  await withDefaultCloudinaryStubs(
    {
      findOne: async (filter) =>
        publicIdFromFilter(filter) === "unchanged/image" ? { _id: listing._id } : null,
      destroy: async (id) => (destroyed.push(id), { result: "ok" }),
    },
    async () => {
      await listingController.updateListing(
        { files: undefined, req: undefined, flash() {}, validatedListing: {}, files: [uploadedFile("unchanged/image")] },
        { locals: { authorizedListing: listing }, redirect() {} },
      );
    },
  );

  assert.deepEqual(destroyed, ["old/remove"]);
  assert.equal(listing.images[0].filename, "unchanged/image");
});

test("failed replacement preserves old images and removes the newly uploaded image", async () => {
  const destroyed = [];
  const persisted = {
    images: [cloudImage("old/keep")],
    image: cloudImage("old/keep"),
  };
  const listing = {
    _id: new mongoose.Types.ObjectId(),
    images: [...persisted.images],
    image: persisted.image,
    async save() {
      throw new Error("simulated database failure");
    },
  };
  const req = {
    files: [uploadedFile("new/failed")],
    validatedListing: { title: "Updated property title" },
    flash() {},
  };

  await withDefaultCloudinaryStubs(
    {
      findOne: async () => null,
      destroy: async (id) => (destroyed.push(id), { result: "ok" }),
    },
    async () => {
      await assert.rejects(
        listingController.updateListing(req, { locals: { authorizedListing: listing }, redirect() {} }),
        /simulated database failure/,
      );
      markPropertyUploadsComplete(req, {}, () => {});
      await new Promise((resolve) => {
        cleanupUploadedAssetsOnError(new Error("validation or database failure"), req, {}, () => resolve());
      });
    },
  );

  assert.deepEqual(destroyed, ["new/failed"]);
  assert.equal(persisted.images[0].filename, "old/keep");
  assert.equal(persisted.image.filename, "old/keep");
  assert.deepEqual(persisted.images, [cloudImage("old/keep")]);
});

test("validation failures after a completed upload clean up uploaded files", async () => {
  const destroyed = [];
  const req = { files: [uploadedFile("new/invalid-form")] };
  const originalError = new Error("invalid property fields");

  await withDefaultCloudinaryStubs(
    {
      findOne: async () => null,
      destroy: async (id) => (destroyed.push(id), { result: "ok" }),
    },
    async () => {
      markPropertyUploadsComplete(req, {}, () => {});
      await new Promise((resolve) => {
        cleanupUploadedAssetsOnError(originalError, req, {}, (passedError) => {
          assert.equal(passedError, originalError);
          resolve();
        });
      });
    },
  );

  assert.deepEqual(destroyed, ["new/invalid-form"]);
});

test("owner property deletion removes images after deleting the authorized record", async () => {
  const events = [];
  const listing = validListing({
    approvalStatus: "pending",
    images: [cloudImage("owner/a"), cloudImage("owner/b")],
    image: cloudImage("owner/a"),
  });
  const originalDelete = Listing.findByIdAndDelete;
  const originalFavouriteDelete = Favourite.deleteMany;
  Listing.findByIdAndDelete = async () => (events.push("database-delete"), listing);
  Favourite.deleteMany = async () => {};

  try {
    await withDefaultCloudinaryStubs(
      {
        findOne: async () => null,
        destroy: async (id) => (events.push(`destroy:${id}`), { result: "ok" }),
      },
      async () => {
        await listingController.deleteListing(
          { user: { _id: listing.owner }, flash() {}, session: {} },
          { locals: { authorizedListing: listing }, redirect() {} },
        );
      },
    );
  } finally {
    Listing.findByIdAndDelete = originalDelete;
    Favourite.deleteMany = originalFavouriteDelete;
  }

  assert.equal(events[0], "database-delete");
  assert.deepEqual(new Set(events.slice(1)), new Set(["destroy:owner/a", "destroy:owner/b"]));
});

test("admin deletion also cleans images after the property record is deleted", async () => {
  const events = [];
  const listing = validListing({ approvalStatus: "pending", image: cloudImage("admin/image") });
  const originalFindById = Listing.findById;
  const originalDelete = Listing.findByIdAndDelete;
  const originalFavouriteDelete = Favourite.deleteMany;
  const originalUserExists = User.exists;
  Listing.findById = async () => listing;
  Listing.findByIdAndDelete = async () => (events.push("database-delete"), listing);
  Favourite.deleteMany = async () => events.push("favourites-delete");
  User.exists = async () => ({ _id: listing.owner });

  try {
    await withDefaultCloudinaryStubs(
      {
        findOne: async () => null,
        destroy: async (id) => (events.push(`destroy:${id}`), { result: "ok" }),
      },
      async () => {
        await adminController.deleteProperty(
          { params: { id: listing._id }, flash() {} },
          { redirect() {} },
          assert.fail,
        );
      },
    );
  } finally {
    Listing.findById = originalFindById;
    Listing.findByIdAndDelete = originalDelete;
    Favourite.deleteMany = originalFavouriteDelete;
    User.exists = originalUserExists;
  }

  assert.equal(events[0], "database-delete");
  assert.ok(events.indexOf("destroy:admin/image") > 0);
  assert.ok(events.indexOf("favourites-delete") > events.indexOf("destroy:admin/image"));
});

test("owners cannot delete incompatible legacy records", async () => {
  const legacy = {
    _id: new mongoose.Types.ObjectId(),
    owner: new mongoose.Types.ObjectId(),
    title: "Wanderlust travel listing",
    image: { filename: "listingimage", url: "https://images.unsplash.com/travel.jpg" },
  };
  const originalDelete = Listing.findByIdAndDelete;
  let deleteCalled = false;
  const flashes = [];
  Listing.findByIdAndDelete = async () => { deleteCalled = true; return legacy; };

  try {
    await listingController.deleteListing(
      { user: { _id: legacy.owner }, flash: (...args) => flashes.push(args) },
      { locals: { authorizedListing: legacy }, redirect(url) { this.destination = url; } },
    );
  } finally {
    Listing.findByIdAndDelete = originalDelete;
  }

  assert.equal(deleteCalled, false);
  assert.equal(flashes[0][0], "error");
  assert.match(flashes[0][1], /protected from deletion/);
});

test("administrators cannot delete incompatible legacy records", async () => {
  const legacy = {
    _id: new mongoose.Types.ObjectId(),
    owner: new mongoose.Types.ObjectId(),
    title: "Wanderlust travel listing",
  };
  const originalFind = Listing.findById;
  const originalDelete = Listing.findByIdAndDelete;
  const originalUserExists = User.exists;
  let deleteCalled = false;
  const flashes = [];
  const res = { redirect(url) { this.destination = url; } };
  Listing.findById = async () => legacy;
  Listing.findByIdAndDelete = async () => { deleteCalled = true; return legacy; };
  User.exists = async () => ({ _id: legacy.owner });

  try {
    await adminController.deleteProperty(
      { params: { id: legacy._id }, flash: (...args) => flashes.push(args) },
      res,
      assert.fail,
    );
  } finally {
    Listing.findById = originalFind;
    Listing.findByIdAndDelete = originalDelete;
    User.exists = originalUserExists;
  }

  assert.equal(deleteCalled, false);
  assert.equal(res.destination, "/admin/properties");
  assert.equal(flashes[0][0], "error");
  assert.match(flashes[0][1], /protected from deletion/);
});

test("successful property deletion reports recoverable Cloudinary cleanup work", async () => {
  const listing = validListing({
    approvalStatus: "pending",
    image: cloudImage("delete/fails"),
    images: [cloudImage("delete/fails")],
  });
  const originalDelete = Listing.findByIdAndDelete;
  const originalFavouriteDelete = Favourite.deleteMany;
  const ledgerCalls = [];
  const flashes = [];
  Listing.findByIdAndDelete = async () => listing;
  Favourite.deleteMany = async () => {};

  try {
    await withDefaultCloudinaryStubs(
      {
        findOne: async () => null,
        destroy: async () => { throw new Error("private provider response"); },
        ledgerUpdate: async (...args) => (ledgerCalls.push(args), { acknowledged: true, modifiedCount: 1 }),
      },
      async () => {
        await listingController.deleteListing(
          { user: { _id: listing.owner }, flash: (...args) => flashes.push(args) },
          { locals: { authorizedListing: listing }, redirect() {} },
        );
      },
    );
  } finally {
    Listing.findByIdAndDelete = originalDelete;
    Favourite.deleteMany = originalFavouriteDelete;
  }

  assert.equal(ledgerCalls.length, 1);
  assert.equal(ledgerCalls[0][0]._id, "delete/fails");
  assert.equal(ledgerCalls[0][1].$set.lastFailure, "cloudinary-delete-failed");
  assert.ok(flashes.some(([type, message]) => type === "error" && /saved for manual retry/.test(message)));
});

test("a failed database deletion preserves images while the property still exists", async () => {
  const listing = { _id: new mongoose.Types.ObjectId(), image: cloudImage("keep/asset") };
  const destroyed = [];
  const originalFindByIdAndDelete = Listing.findByIdAndDelete;
  const originalExists = Listing.exists;
  Listing.findByIdAndDelete = async () => { throw new Error("simulated delete failure"); };
  Listing.exists = async () => ({ _id: listing._id });

  try {
    await withDefaultCloudinaryStubs(
      { destroy: async (id) => (destroyed.push(id), { result: "ok" }) },
      async () => {
        const { deleteListingAndCleanupImages } = require("../utils/cloudinaryAssets.js");
        await assert.rejects(
          deleteListingAndCleanupImages(listing._id, listing),
          /simulated delete failure/,
        );
      },
    );
  } finally {
    Listing.findByIdAndDelete = originalFindByIdAndDelete;
    Listing.exists = originalExists;
  }

  assert.deepEqual(destroyed, []);
});

test("owner authorization stops an unauthorized delete before cleanup", async () => {
  const originalFindById = Listing.findById;
  let forwardedError;
  let proceeded = false;
  Listing.findById = async () => ({ owner: { equals: () => false } });

  try {
    await isOwner(
      { params: { id: "property-id" }, user: { _id: "other-user" } },
      { locals: {} },
      (error) => {
        forwardedError = error;
        if (!error) proceeded = true;
      },
    );
  } finally {
    Listing.findById = originalFindById;
  }

  assert.equal(forwardedError.statusCode, 403);
  assert.equal(proceeded, false);
});

test("local Cloudinary storage streams uploads and maps Cloudinary metadata to Multer fields", async () => {
  let uploadOptions;
  let received = "";
  const result = {
    secure_url: "https://res.cloudinary.com/nivasa-test-cloud/image/upload/nivasa_properties/home-test-id.jpg",
    public_id: "nivasa_properties/home-test-id",
    bytes: 19,
    format: "jpg",
    width: 640,
    height: 480,
    resource_type: "image",
    folder: "nivasa_properties",
  };
  const storage = createCloudinaryMulterStorage({
    cloudinary: {
      uploader: {
        upload_stream(options, callback) {
          uploadOptions = options;
          return new Writable({
            write(chunk, encoding, done) {
              received += chunk.toString();
              done();
            },
            final(done) {
              callback(null, result);
              done();
            },
          });
        },
      },
    },
    params: { folder: "nivasa_properties", allowed_formats: ["jpg", "png"], resource_type: "image" },
    idGenerator: () => "home-test-id",
  });
  const file = { stream: Readable.from([Buffer.from("first "), Buffer.from("image")]) };
  const info = await new Promise((resolve, reject) => {
    storage._handleFile({}, file, (error, uploaded) => error ? reject(error) : resolve(uploaded));
  });

  assert.deepEqual(uploadOptions, {
    folder: "nivasa_properties",
    allowed_formats: ["jpg", "png"],
    resource_type: "image",
    public_id: "nivasa_properties/home-test-id",
  });
  assert.equal(received, "first image");
  assert.deepEqual(info, {
    path: result.secure_url,
    secure_url: result.secure_url,
    filename: result.public_id,
    public_id: result.public_id,
    size: result.bytes,
    bytes: result.bytes,
    format: result.format,
    width: result.width,
    height: result.height,
    resource_type: result.resource_type,
    folder: result.folder,
  });
});

test("default upload IDs are cryptographically shaped, unique, and independent of the filename", async () => {
  const seenIds = [];
  const provider = {
    uploader: {
      upload_stream(options, callback) {
        seenIds.push(options.public_id);
        return new Writable({
          write(chunk, encoding, done) { done(); },
          final(done) {
            callback(null, {
              secure_url: `https://res.cloudinary.com/${process.env.CLOUD_NAME}/image/upload/${options.public_id}.jpg`,
              public_id: options.public_id,
              bytes: 1,
            });
            done();
          },
        });
      },
    },
  };
  const storage = createCloudinaryMulterStorage({
    cloudinary: provider,
    params: { folder: "nivasa_properties" },
  });

  for (const originalname of ["villa.jpg", "../../owner-private.jpg"]) {
    const result = await invokeStorage(storage, new EventEmitter(), {
      originalname,
      stream: Readable.from([Buffer.from("x")]),
    }).completion;
    assert.equal(result.error, null);
  }

  assert.equal(new Set(seenIds).size, 2);
  assert.ok(seenIds.every((id) => /^nivasa_properties\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)));
  assert.ok(seenIds.every((id) => !id.includes("owner-private")));
});

test("local Cloudinary storage removal calls the provider with the stored public ID", async () => {
  const deleted = [];
  const storage = createCloudinaryMulterStorage({
    cloudinary: {
      uploader: {
        upload_stream() { return new Writable({ write(chunk, encoding, done) { done(); } }); },
        destroy(publicId, options, callback) {
          deleted.push({ publicId, options });
          callback(null, { result: "ok" });
        },
      },
    },
  });

  await new Promise((resolve, reject) => {
    storage._removeFile({}, { filename: "nivasa_properties/stored-public-id" }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });

  assert.deepEqual(deleted, [
    { publicId: "nivasa_properties/stored-public-id", options: { invalidate: true } },
  ]);
});

test("Multer partial failure uses local Cloudinary storage and records cleanup failures", async () => {
  let uploadCount = 0;
  const destroyedIds = [];
  const generatedIds = ["first", "partial"];
  const ledger = memoryCleanupCollection();
  const provider = {
    uploader: {
      upload_stream(options, callback) {
        uploadCount += 1;
        const currentUpload = uploadCount;
        return new Writable({
          write(chunk, encoding, done) { done(); },
          final(done) {
            if (currentUpload === 2) {
              // Cloudinary's callback supplies only the error on failure.
              callback(new Error("mock upload failure"));
            }
            else {
              callback(null, {
                secure_url: `https://res.cloudinary.com/${process.env.CLOUD_NAME}/image/upload/nivasa_properties/first.png`,
                bytes: 11,
                public_id: options.public_id,
              });
            }
            done();
          },
        });
      },
      async destroy(publicId) {
        destroyedIds.push(publicId);
        throw new Error("private Cloudinary deletion failure");
      },
    },
  };
  const cloudinaryStorage = createCloudinaryMulterStorage({
    cloudinary: provider,
    params: { folder: "nivasa_properties", resource_type: "image" },
    idGenerator: () => generatedIds.shift(),
  });
  const manager = createCloudinaryAssetManager({
    listingCollection: { findOne: async () => null },
    cleanupCollection: ledger,
    cloudName: process.env.CLOUD_NAME,
    cloudinaryClient: provider,
    logger() {},
  });
  const storage = createManagedCloudinaryStorage(cloudinaryStorage, manager);
  const boundary = "nivasa-mock-upload-boundary";
  const body = [
    `--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="first.png"\r\nContent-Type: image/png\r\n\r\nfirst image\r\n`,
    `--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="second.png"\r\nContent-Type: image/png\r\n\r\nsecond image\r\n`,
    `--${boundary}--\r\n`,
  ].join("");
  const req = Readable.from([Buffer.from(body)]);
  req.headers = {
    "content-type": `multipart/form-data; boundary=${boundary}`,
    "transfer-encoding": "chunked",
  };
  req.method = "POST";
  const error = await new Promise((resolve) => {
    multer({ storage }).array("images", 8)(req, {}, resolve);
  });

  assert.match(error.message, /mock upload failure/);
  assert.equal(uploadCount, 2);
  assert.deepEqual(destroyedIds, ["nivasa_properties/first"]);
  assert.equal(ledger.records.get("nivasa_properties/first").attempts, 1);
  const ambiguousRecord = ledger.records.get("nivasa_properties/partial");
  assert.equal(ambiguousRecord.attempts, 0);
  assert.equal(ambiguousRecord.ambiguousUpload, true);
  assert.ok(ambiguousRecord.nextAttemptAt instanceof Date);
});

test("Cloudinary's error-only callback queues the preassigned ID without assuming response metadata", async () => {
  const ledger = memoryCleanupCollection();
  let uploadOptions;
  const provider = {
    uploader: {
      upload_stream(options, callback) {
        uploadOptions = options;
        return new Writable({
          write(chunk, encoding, done) { done(); },
          final(done) {
            callback(new Error("provider response was lost"));
            done();
          },
        });
      },
      async destroy() { return { result: "not found" }; },
    },
  };
  const manager = createCloudinaryAssetManager({
    listingCollection: { findOne: async () => null },
    cleanupCollection: ledger,
    cloudName: process.env.CLOUD_NAME,
    cloudinaryClient: provider,
    logger() {},
  });
  const storage = createManagedCloudinaryStorage(
    createCloudinaryMulterStorage({
      cloudinary: provider,
      params: { folder: "nivasa_properties", resource_type: "image" },
      idGenerator: () => "error-only-id",
    }),
    manager,
  );
  const result = await invokeStorage(storage, new EventEmitter(), {
    stream: Readable.from([Buffer.from("image bytes")]),
  }).completion;

  assert.match(result.error.message, /response was lost/);
  assert.deepEqual(uploadOptions, {
    folder: "nivasa_properties",
    resource_type: "image",
    public_id: "nivasa_properties/error-only-id",
  });
  const record = ledger.records.get("nivasa_properties/error-only-id");
  assert.equal(record.ambiguousUpload, true);
  assert.equal(record.attempts, 0);
  assert.ok(record.nextAttemptAt instanceof Date);
});

test("an already-aborted request never starts a Cloudinary upload", async () => {
  let uploadCalls = 0;
  const storage = createCloudinaryMulterStorage({
    cloudinary: { uploader: { upload_stream() { uploadCalls += 1; } } },
    params: { folder: "nivasa_properties" },
    idGenerator: () => "before-start-id",
  });
  const req = new EventEmitter();
  req.aborted = true;
  req.complete = false;
  const file = { stream: new PassThrough() };
  const call = invokeStorage(storage, req, file);
  const result = await call.completion;

  assert.match(result.error.message, /already aborted/);
  assert.equal(result.info.uploadAttempted, false);
  assert.equal(uploadCalls, 0);
  assert.equal(call.calls(), 1);
  assert.equal(req.listenerCount("aborted"), 0);
  assert.equal(file.stream.listenerCount("error"), 0);
});

test("an abort while upload options resolve prevents the provider call", async () => {
  const optionsDeferred = deferred();
  const optionsStarted = deferred();
  let uploadCalls = 0;
  const storage = createCloudinaryMulterStorage({
    cloudinary: { uploader: { upload_stream() { uploadCalls += 1; } } },
    params: () => {
      optionsStarted.resolve();
      return optionsDeferred.promise;
    },
    idGenerator: () => "options-abort-id",
  });
  const req = new EventEmitter();
  req.complete = false;
  const file = { stream: new PassThrough() };
  const call = invokeStorage(storage, req, file);
  await optionsStarted.promise;

  req.aborted = true;
  req.emit("aborted");
  const result = await call.completion;
  optionsDeferred.resolve({ folder: "nivasa_properties" });
  await tick();

  assert.match(result.error.message, /Request aborted/);
  assert.equal(uploadCalls, 0);
  assert.equal(call.calls(), 1);
  assert.equal(file.stream.destroyed, true);
  assert.equal(req.listenerCount("aborted"), 0);
});

test("rejected asynchronous upload options fail once without starting an upload", async () => {
  let uploadCalls = 0;
  const storage = createCloudinaryMulterStorage({
    cloudinary: { uploader: { upload_stream() { uploadCalls += 1; } } },
    params: async () => { throw new Error("upload options unavailable"); },
    idGenerator: () => "option-rejection-id",
  });
  const call = invokeStorage(storage, new EventEmitter(), {
    stream: new PassThrough(),
  });
  const result = await call.completion;

  assert.match(result.error.message, /options unavailable/);
  assert.equal(result.info.uploadAttempted, false);
  assert.equal(uploadCalls, 0);
  assert.equal(call.calls(), 1);
});

test("an abort during upload queues its ID and safely ignores a late success", async () => {
  const ledger = memoryCleanupCollection();
  const started = deferred();
  let uploadOptions;
  let uploadCallback;
  let uploadStream;
  const provider = {
    uploader: {
      upload_stream(options, callback) {
        uploadOptions = options;
        uploadCallback = callback;
        uploadStream = new PassThrough();
        started.resolve();
        return uploadStream;
      },
      async destroy() { return { result: "not found" }; },
    },
  };
  const manager = createCloudinaryAssetManager({
    listingCollection: { findOne: async () => null },
    cleanupCollection: ledger,
    cloudName: process.env.CLOUD_NAME,
    cloudinaryClient: provider,
    logger() {},
  });
  const storage = createManagedCloudinaryStorage(
    createCloudinaryMulterStorage({
      cloudinary: provider,
      params: { folder: "nivasa_properties" },
      idGenerator: () => "abort-during-upload-id",
    }),
    manager,
  );
  const req = new EventEmitter();
  req.complete = false;
  const file = { stream: new PassThrough() };
  const call = invokeStorage(storage, req, file);
  await started.promise;
  file.stream.write("partial image");

  req.aborted = true;
  req.emit("aborted");
  const result = await call.completion;
  assert.match(result.error.message, /Request aborted/);
  assert.equal(uploadStream.destroyed, true);
  assert.equal(ledger.records.get(uploadOptions.public_id).ambiguousUpload, true);

  uploadCallback(null, {
    secure_url: `https://res.cloudinary.com/${process.env.CLOUD_NAME}/image/upload/${uploadOptions.public_id}.jpg`,
    public_id: uploadOptions.public_id,
    bytes: 12,
  });
  await tick();
  assert.equal(call.calls(), 1);
  assert.equal(ledger.records.has(uploadOptions.public_id), true);
  assert.equal(req.listenerCount("aborted"), 0);
});

test("an incomplete request close aborts the active upload", async () => {
  let uploadStream;
  const provider = {
    uploader: {
      upload_stream() {
        uploadStream = new PassThrough();
        return uploadStream;
      },
    },
  };
  const req = new EventEmitter();
  req.complete = false;
  const file = { stream: new PassThrough() };
  const call = invokeStorage(
    createCloudinaryMulterStorage({
      cloudinary: provider,
      params: { folder: "nivasa_properties" },
      idGenerator: () => "incomplete-close-id",
    }),
    req,
    file,
  );
  await tick();

  req.emit("close");
  const result = await call.completion;

  assert.match(result.error.message, /Request aborted/);
  assert.equal(uploadStream.destroyed, true);
  assert.equal(call.calls(), 1);
  assert.equal(req.listenerCount("close"), 0);
});

test("upload stream errors become one callback and a durable ambiguous cleanup task", async () => {
  const ledger = memoryCleanupCollection();
  let uploadStream;
  const provider = {
    uploader: {
      upload_stream() {
        uploadStream = new Writable({ write(chunk, encoding, done) { done(); } });
        return uploadStream;
      },
      async destroy() { return { result: "not found" }; },
    },
  };
  const manager = createCloudinaryAssetManager({
    listingCollection: { findOne: async () => null },
    cleanupCollection: ledger,
    cloudName: process.env.CLOUD_NAME,
    cloudinaryClient: provider,
    logger() {},
  });
  const storage = createManagedCloudinaryStorage(
    createCloudinaryMulterStorage({
      cloudinary: provider,
      params: { folder: "nivasa_properties" },
      idGenerator: () => "upload-stream-error-id",
    }),
    manager,
  );
  const call = invokeStorage(storage, new EventEmitter(), {
    stream: new PassThrough(),
  });
  await tick();
  uploadStream.destroy(new Error("provider stream failed"));
  const result = await call.completion;

  assert.match(result.error.message, /provider stream failed/);
  assert.equal(call.calls(), 1);
  assert.equal(ledger.records.get("nivasa_properties/upload-stream-error-id").ambiguousUpload, true);
});

test("incoming file stream errors stop Cloudinary and keep the assigned ID recoverable", async () => {
  const ledger = memoryCleanupCollection();
  let uploadStream;
  const provider = {
    uploader: {
      upload_stream() {
        uploadStream = new PassThrough();
        return uploadStream;
      },
      async destroy() { return { result: "not found" }; },
    },
  };
  const manager = createCloudinaryAssetManager({
    listingCollection: { findOne: async () => null },
    cleanupCollection: ledger,
    cloudName: process.env.CLOUD_NAME,
    cloudinaryClient: provider,
    logger() {},
  });
  const storage = createManagedCloudinaryStorage(
    createCloudinaryMulterStorage({
      cloudinary: provider,
      params: { folder: "nivasa_properties" },
      idGenerator: () => "file-stream-error-id",
    }),
    manager,
  );
  const file = { stream: new PassThrough() };
  const call = invokeStorage(storage, new EventEmitter(), file);
  await tick();
  file.stream.destroy(new Error("incoming stream failed"));
  const result = await call.completion;

  assert.match(result.error.message, /incoming stream failed/);
  assert.equal(call.calls(), 1);
  assert.equal(uploadStream.destroyed, true);
  assert.equal(ledger.records.get("nivasa_properties/file-stream-error-id").ambiguousUpload, true);
});

test("normal request close after the body is complete does not abort an upload", async () => {
  let providerCallback;
  let cleanupCalls = 0;
  let ambiguousCalls = 0;
  const provider = {
    uploader: {
      upload_stream(options, callback) {
        providerCallback = callback;
        return new Writable({
          write(chunk, encoding, done) { done(); },
        });
      },
    },
  };
  const manager = {
    async queueAmbiguousUploadCleanup() { ambiguousCalls += 1; },
    async cleanupUploadedFiles() { cleanupCalls += 1; },
  };
  const storage = createManagedCloudinaryStorage(
    createCloudinaryMulterStorage({
      cloudinary: provider,
      params: { folder: "nivasa_properties" },
      idGenerator: () => "normal-close-id",
    }),
    manager,
  );
  const req = new EventEmitter();
  req.complete = true;
  req.readableEnded = true;
  const call = invokeStorage(storage, req, { stream: Readable.from([Buffer.from("image")]) });
  await tick();
  req.emit("close");
  await tick();
  assert.equal(call.calls(), 0);

  providerCallback(null, {
    secure_url: `https://res.cloudinary.com/${process.env.CLOUD_NAME}/image/upload/nivasa_properties/normal-close-id.jpg`,
    public_id: "nivasa_properties/normal-close-id",
    bytes: 5,
  });
  const result = await call.completion;

  assert.equal(result.error, null);
  assert.equal(result.info.filename, "nivasa_properties/normal-close-id");
  assert.equal(cleanupCalls, 0);
  assert.equal(ambiguousCalls, 0);
});

test("success and error callbacks racing settle Multer only once", async () => {
  const errorFirstProvider = {
    uploader: {
      upload_stream(options, callback) {
        return new Writable({
          write(chunk, encoding, done) { done(); },
          final(done) {
            callback(new Error("error won"));
            callback(null, {
              secure_url: "https://res.cloudinary.com/nivasa-test-cloud/image/upload/nivasa_properties/race-error-first.jpg",
              public_id: options.public_id,
              bytes: 1,
            });
            done();
          },
        });
      },
    },
  };
  const errorFirst = invokeStorage(
    createCloudinaryMulterStorage({
      cloudinary: errorFirstProvider,
      params: { folder: "nivasa_properties" },
      idGenerator: () => "race-error-first",
    }),
    new EventEmitter(),
    { stream: Readable.from([Buffer.from("x")]) },
  );
  const failed = await errorFirst.completion;
  assert.match(failed.error.message, /error won/);
  assert.equal(errorFirst.calls(), 1);

  const successFirstProvider = {
    uploader: {
      upload_stream(options, callback) {
        return new Writable({
          write(chunk, encoding, done) { done(); },
          final(done) {
            callback(null, {
              secure_url: "https://res.cloudinary.com/nivasa-test-cloud/image/upload/nivasa_properties/race-success-first.jpg",
              public_id: options.public_id,
              bytes: 1,
            });
            callback(new Error("late error"));
            done();
          },
        });
      },
    },
  };
  const successFirst = invokeStorage(
    createCloudinaryMulterStorage({
      cloudinary: successFirstProvider,
      params: { folder: "nivasa_properties" },
      idGenerator: () => "race-success-first",
    }),
    new EventEmitter(),
    { stream: Readable.from([Buffer.from("x")]) },
  );
  const uploaded = await successFirst.completion;
  assert.equal(uploaded.error, null);
  assert.equal(uploaded.info.filename, "nivasa_properties/race-success-first");
  assert.equal(successFirst.calls(), 1);
});

test("ambiguous cleanup retains not-found tasks and retries after the provider may finish", async () => {
  const ledger = memoryCleanupCollection();
  let nowMs = Date.UTC(2026, 0, 1);
  let destroyResult = { result: "not found" };
  const destroyed = [];
  const manager = createCloudinaryAssetManager({
    listingCollection: { findOne: async () => null },
    cleanupCollection: ledger,
    cloudName: process.env.CLOUD_NAME,
    cloudinaryClient: {
      uploader: {
        async destroy(publicId) {
          destroyed.push(publicId);
          return destroyResult;
        },
      },
    },
    now: () => new Date(nowMs),
    ambiguousRetryBaseMs: 1000,
    logger() {},
  });
  const publicId = "nivasa_properties/late-asset-id";
  await manager.queueAmbiguousUploadCleanup(publicId);
  const record = ledger.records.get(publicId);
  assert.equal(record.ambiguousUpload, true);
  assert.equal(record.attempts, 0);

  const beforeDue = await manager.retryPendingAssets();
  assert.equal(beforeDue.attempted, 0);
  nowMs = record.nextAttemptAt.getTime() + 1;
  const notFound = await manager.retryPendingAssets();
  assert.equal(notFound.alreadyMissing, 1);
  assert.equal(notFound.queued, 1);
  assert.equal(ledger.records.has(publicId), true);
  assert.equal(ledger.records.get(publicId).lastFailure, "ambiguous-upload-not-found");
  assert.equal(ledger.records.get(publicId).notFoundCount, 1);

  destroyResult = { result: "ok" };
  nowMs = ledger.records.get(publicId).nextAttemptAt.getTime() + 1;
  const laterSuccess = await manager.retryPendingAssets();
  assert.equal(laterSuccess.deleted, 1);
  assert.equal(ledger.records.has(publicId), false);
  assert.deepEqual(destroyed, [publicId, publicId]);
});

test("ambiguous cleanup retries never delete an asset still referenced by a listing", async () => {
  const ledger = memoryCleanupCollection();
  const now = new Date(Date.UTC(2026, 0, 1));
  const destroyed = [];
  const manager = createCloudinaryAssetManager({
    listingCollection: { findOne: async () => ({ _id: "still-referenced" }) },
    cleanupCollection: ledger,
    cloudName: process.env.CLOUD_NAME,
    cloudinaryClient: {
      uploader: {
        async destroy(publicId) { destroyed.push(publicId); return { result: "ok" }; },
      },
    },
    now: () => now,
    logger() {},
  });
  const publicId = "nivasa_properties/referenced-asset-id";
  await manager.queueAmbiguousUploadCleanup(publicId);
  ledger.records.get(publicId).nextAttemptAt = new Date(now.getTime() - 1);

  const result = await manager.retryPendingAssets();

  assert.equal(result.shared, 1);
  assert.deepEqual(destroyed, []);
  assert.equal(ledger.records.has(publicId), true);
});

test("a normal completed managed upload does not enqueue cleanup", async () => {
  let queueCalls = 0;
  let cleanupCalls = 0;
  const provider = {
    uploader: {
      upload_stream(options, callback) {
        return new Writable({
          write(chunk, encoding, done) { done(); },
          final(done) {
            callback(null, {
              secure_url: `https://res.cloudinary.com/${process.env.CLOUD_NAME}/image/upload/${options.public_id}.jpg`,
              public_id: options.public_id,
              bytes: 5,
            });
            done();
          },
        });
      },
    },
  };
  const manager = {
    async queueAmbiguousUploadCleanup() { queueCalls += 1; },
    async cleanupUploadedFiles() { cleanupCalls += 1; },
  };
  const storage = createManagedCloudinaryStorage(
    createCloudinaryMulterStorage({
      cloudinary: provider,
      params: { folder: "nivasa_properties" },
      idGenerator: () => "normal-upload-id",
    }),
    manager,
  );
  const result = await invokeStorage(storage, new EventEmitter(), {
    stream: Readable.from([Buffer.from("image")]),
  }).completion;

  assert.equal(result.error, null);
  assert.equal(result.info.filename, "nivasa_properties/normal-upload-id");
  assert.equal(queueCalls, 0);
  assert.equal(cleanupCalls, 0);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable, Writable } = require("node:stream");
const Module = require("node:module");
const Listing = require("../models/listing.js");
const CloudinaryCleanup = require("../models/cloudinaryCleanup.js");
const { createCloudinaryMulterStorage } = require("../utils/cloudinaryStorage.js");
const cloudinary = {
  config: () => ({ cloud_name: "nivasa-test-cloud" }),
  uploader: { upload_stream() { throw new Error("test provider was not configured"); } },
};
const fakeCloudConfig = new Module(require.resolve("../cloudConfig.js"));
fakeCloudConfig.filename = require.resolve("../cloudConfig.js");
fakeCloudConfig.loaded = true;
fakeCloudConfig.exports = {
  cloudinary,
  storage: createCloudinaryMulterStorage({ cloudinary, params: { folder: "nivasa_properties", resource_type: "image" } }),
};
require.cache[fakeCloudConfig.filename] = fakeCloudConfig;
const listingRouter = require("../routes/listing.js");
const {
  developmentUploadDiagnostic,
  propertyUploadCategory,
  propertyUploadResponse,
} = require("../utils/propertyUploadErrors.js");

const boundary = "nivasa-property-image-test";
const cloudName = "nivasa-test-cloud";

function multipartRequest(files, { token = "test-csrf-token" } = {}) {
  const parts = [
    `--${boundary}\r\nContent-Disposition: form-data; name="_csrf"\r\n\r\n${token}\r\n`,
  ];
  for (const file of files) {
    parts.push(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.mimetype}\r\n\r\n`,
      file.buffer,
      Buffer.from("\r\n"),
    );
  }
  parts.push(`--${boundary}--\r\n`);
  const request = Readable.from(parts.map((part) => Buffer.isBuffer(part) ? part : Buffer.from(part)));
  request.headers = {
    "content-type": `multipart/form-data; boundary=${boundary}`,
    "transfer-encoding": "chunked",
  };
  request.method = "POST";
  request.session = { csrfToken: token };
  return request;
}

function runUpload(request) {
  return new Promise((resolve) => {
    listingRouter.propertyImageUploadMiddleware(request, {}, (error) => resolve({ error, files: request.files || [] }));
  });
}

test("configured multipart field streams one and multiple property images with Cloudinary metadata", async (t) => {
  const originalUploadStream = cloudinary.uploader.upload_stream;
  const originalFindOne = Listing.collection.findOne;
  const originalDestroy = cloudinary.uploader.destroy;
  const originalLedgerUpdate = CloudinaryCleanup.collection.updateOne;
  const ids = [];
  Listing.collection.findOne = async () => null;
  cloudinary.uploader.destroy = async () => ({ result: "ok" });
  CloudinaryCleanup.collection.updateOne = async () => ({ acknowledged: true });
  cloudinary.uploader.upload_stream = (options, callback) => {
    ids.push(options.public_id);
    return new Writable({
      write(_chunk, _encoding, done) { done(); },
      final(done) {
        callback(null, {
          secure_url: `https://res.cloudinary.com/${cloudName}/image/upload/${options.public_id}.jpg`,
          public_id: options.public_id,
          bytes: 5,
          format: "jpg",
        });
        done();
      },
    });
  };
  t.after(() => {
    cloudinary.uploader.upload_stream = originalUploadStream;
    Listing.collection.findOne = originalFindOne;
    cloudinary.uploader.destroy = originalDestroy;
    CloudinaryCleanup.collection.updateOne = originalLedgerUpdate;
  });

  assert.equal(listingRouter.propertyImageField, "listing[images]");
  const files = ["one.jpg", "two.jpg"].map((filename) => ({
    field: listingRouter.propertyImageField,
    filename,
    mimetype: "image/jpeg",
    buffer: Buffer.from("image"),
  }));

  for (const count of [1, 2]) {
    const { error, files: uploaded } = await runUpload(multipartRequest(files.slice(0, count)));
    assert.equal(error, undefined);
    assert.equal(uploaded.length, count);
    assert.ok(uploaded.every((file) => file.path.startsWith(`https://res.cloudinary.com/${cloudName}/`)));
    assert.ok(uploaded.every((file) => file.filename.startsWith("nivasa_properties/")));
    assert.ok(uploaded.every((file) => file.public_id === file.filename));
    assert.ok(uploaded.every((file) => file.bytes === 5));
  }
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
});

test("unexpected multipart field and disallowed image type are rejected before provider upload", async (t) => {
  const originalUploadStream = cloudinary.uploader.upload_stream;
  let providerCalls = 0;
  cloudinary.uploader.upload_stream = () => {
    providerCalls += 1;
    throw new Error("provider must not be called for rejected files");
  };
  t.after(() => { cloudinary.uploader.upload_stream = originalUploadStream; });

  const wrongField = await runUpload(multipartRequest([{
    field: "images",
    filename: "home.jpg",
    mimetype: "image/jpeg",
    buffer: Buffer.from("image"),
  }]));
  assert.equal(wrongField.error.code, "LIMIT_UNEXPECTED_FILE");
  assert.equal(propertyUploadCategory(wrongField.error), "multipart-validation");
  assert.equal(propertyUploadResponse(wrongField.error).statusCode, 400);

  const rejectedType = await runUpload(multipartRequest([{
    field: listingRouter.propertyImageField,
    filename: "home.svg",
    mimetype: "image/svg+xml",
    buffer: Buffer.from("image"),
  }]));
  assert.equal(rejectedType.error.statusCode, 400);
  assert.equal(propertyUploadCategory(rejectedType.error), "upload-validation");
  assert.equal(providerCalls, 0);
});

test("file-size and provider failures keep the original error and return safe statuses", async (t) => {
  const originalUploadStream = cloudinary.uploader.upload_stream;
  const originalFindOne = Listing.collection.findOne;
  const originalDestroy = cloudinary.uploader.destroy;
  const originalLedgerUpdate = CloudinaryCleanup.collection.updateOne;
  Listing.collection.findOne = async () => null;
  cloudinary.uploader.destroy = async () => ({ result: "ok" });
  CloudinaryCleanup.collection.updateOne = async () => ({ acknowledged: true });
  cloudinary.uploader.upload_stream = (_options, callback) => new Writable({
    write(_chunk, _encoding, done) { done(); },
    final(done) {
      callback(new Error("mock provider failure"));
      done();
    },
  });
  t.after(() => {
    cloudinary.uploader.upload_stream = originalUploadStream;
    Listing.collection.findOne = originalFindOne;
    cloudinary.uploader.destroy = originalDestroy;
    CloudinaryCleanup.collection.updateOne = originalLedgerUpdate;
  });

  const providerResult = await runUpload(multipartRequest([{
    field: listingRouter.propertyImageField,
    filename: "home.jpg",
    mimetype: "image/jpeg",
    buffer: Buffer.from("image"),
  }]));
  assert.match(providerResult.error.message, /mock provider failure/);
  assert.equal(propertyUploadCategory(providerResult.error), "cloudinary-provider");
  assert.equal(propertyUploadResponse(providerResult.error).statusCode, 502);
  assert.deepEqual(developmentUploadDiagnostic(providerResult.error).configurationPresence, {
    cloudNamePresent: true,
    apiKeyPresent: false,
    apiSecretPresent: false,
  });
  assert.equal(developmentUploadDiagnostic(providerResult.error).uploadMode, "signed");

  cloudinary.uploader.upload_stream = (_options, callback) => new Writable({
    write(_chunk, _encoding, done) { done(); },
    final(done) {
      callback(null, {
        secure_url: `https://res.cloudinary.com/${cloudName}/image/upload/nivasa_properties/size-test.jpg`,
        public_id: "nivasa_properties/size-test",
        bytes: 8 * 1024 * 1024,
      });
      done();
    },
  });
  const oversized = await runUpload(multipartRequest([{
    field: listingRouter.propertyImageField,
    filename: "large.jpg",
    mimetype: "image/jpeg",
    buffer: Buffer.alloc(8 * 1024 * 1024 + 1),
  }]));
  assert.equal(oversized.error.code, "LIMIT_FILE_SIZE");
  assert.equal(propertyUploadResponse(oversized.error).statusCode, 413);
});

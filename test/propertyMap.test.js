const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const { createCloudinaryMulterStorage } = require("../utils/cloudinaryStorage.js");
const mockCloudinary = {
  config: () => ({ cloud_name: "nivasa-test-cloud" }),
  uploader: { upload_stream() { throw new Error("map tests do not upload images"); } },
};
const cloudConfigPath = require.resolve("../cloudConfig.js");
const fakeCloudConfig = new Module(cloudConfigPath);
fakeCloudConfig.filename = cloudConfigPath;
fakeCloudConfig.loaded = true;
fakeCloudConfig.exports = {
  cloudinary: mockCloudinary,
  storage: createCloudinaryMulterStorage({ cloudinary: mockCloudinary, params: { folder: "nivasa_properties" } }),
};
require.cache[cloudConfigPath] = fakeCloudConfig;
const listingController = require("../controllers/listings.js");
const { listingSchema } = require("../schema.js");

const validListing = {
  title: "A comfortable city apartment",
  description: "A bright, carefully maintained apartment close to everyday amenities.",
  listingType: "sale",
  propertyType: "Apartment",
  price: 2500000,
  location: "Indiranagar",
  city: "Bengaluru",
  state: "Karnataka",
  country: "India",
};

test("new and edit listing forms expose the map picker and paired coordinates", () => {
  for (const filename of ["new.ejs", "edit.ejs"]) {
    const template = fs.readFileSync(path.join(__dirname, "../views/listings", filename), "utf8");
    assert.match(template, /data-property-map/);
    assert.match(template, /data-map-search/);
    assert.match(template, /name="listing\[latitude\]"/);
    assert.match(template, /name="listing\[longitude\]"/);
  }

  const mapScript = fs.readFileSync(path.join(__dirname, "../public/js/map.js"), "utf8");
  assert.match(mapScript, /map\.on\("click"/);
  assert.match(mapScript, /open-meteo\.com\/v1\/search/);
  assert.match(mapScript, /data-property-map/);
});

test("coordinates validate as a pair within geographic bounds", () => {
  const accepted = listingSchema.validate({
    listing: { ...validListing, latitude: "12.9716", longitude: "77.5946" },
  });
  assert.equal(accepted.error, undefined);
  assert.equal(accepted.value.listing.latitude, 12.9716);
  assert.equal(accepted.value.listing.longitude, 77.5946);

  const blank = listingSchema.validate({
    listing: { ...validListing, latitude: "", longitude: "" },
  });
  assert.equal(blank.error, undefined);
  assert.equal(blank.value.listing.latitude, undefined);
  assert.equal(blank.value.listing.longitude, undefined);

  const unpaired = listingSchema.validate({
    listing: { ...validListing, latitude: "12.9", longitude: "" },
  });
  assert.ok(unpaired.error);
  assert.match(unpaired.error.message, /latitude.*longitude|longitude.*latitude/i);

  const outOfBounds = listingSchema.validate({
    listing: { ...validListing, latitude: "91", longitude: "181" },
  }, { abortEarly: false });
  assert.ok(outOfBounds.error);
  const messages = outOfBounds.error.details.map((detail) => detail.message).join(" ");
  assert.match(messages, /Latitude cannot exceed 90/);
  assert.match(messages, /Longitude cannot exceed 180/);
});

test("Mongoose schema and listing creation persist selected coordinates", async () => {
  const document = new Listing({
    ...validListing,
    owner: new mongoose.Types.ObjectId(),
    latitude: 12.9716,
    longitude: 77.5946,
  });
  await assert.doesNotReject(document.validate());
  const incompleteCoordinates = new Listing({
    ...validListing,
    owner: new mongoose.Types.ObjectId(),
    latitude: 12.9716,
  });
  await assert.rejects(incompleteCoordinates.validate(), (error) => {
    assert.equal(error.name, "ValidationError");
    assert.match(error.errors.longitude.message, /provided together/);
    return true;
  });

  const originalSave = Listing.prototype.save;
  let savedDocument;
  Listing.prototype.save = async function saveForTest() {
    savedDocument = this;
    return this;
  };
  const flashes = [];
  const redirects = [];
  try {
    await listingController.createListing({
      validatedListing: { ...validListing, latitude: 12.9716, longitude: 77.5946 },
      user: { _id: document.owner },
      files: [],
      flash: (...args) => flashes.push(args),
    }, {
      redirect: (url) => redirects.push(url),
    });
  } finally {
    Listing.prototype.save = originalSave;
  }

  assert.equal(savedDocument.latitude, 12.9716);
  assert.equal(savedDocument.approvalStatus, "pending");
  assert.ok(!savedDocument.isDemo && !savedDocument.demoSeedKey);
  assert.equal(savedDocument.longitude, 77.5946);
  assert.deepEqual(flashes[0], ["success", "Property submitted. It will appear publicly after approval."]);
  assert.equal(redirects.length, 1);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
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

test("numeric validation accepts supported values and optional blank fields", () => {
  const { error, value } = listingSchema.validate(
    { listing: { ...validListing, bedrooms: "0", bathrooms: "1.5", areaSqFt: "980" } },
    { abortEarly: false },
  );

  assert.equal(error, undefined);
  assert.equal(value.listing.bedrooms, 0);
  assert.equal(value.listing.bathrooms, 1.5);
  assert.equal(value.listing.areaSqFt, 980);

  const blankResult = listingSchema.validate({ listing: { ...validListing, bedrooms: "", bathrooms: "", areaSqFt: "" } });
  assert.equal(blankResult.error, undefined);
});

test("numeric validation rejects invalid values with field-specific messages", () => {
  const { error } = listingSchema.validate(
    {
      listing: {
        ...validListing,
        price: "0",
        bedrooms: "1.5",
        bathrooms: "1.25",
        areaSqFt: "0",
      },
    },
    { abortEarly: false },
  );

  assert.ok(error);
  const messages = error.details.map((detail) => detail.message).join(" ");
  assert.match(messages, /Price must be greater than zero/);
  assert.match(messages, /Bedrooms must be a whole number/);
  assert.match(messages, /Bathrooms must use 0\.5 increments/);
  assert.match(messages, /Area must be greater than zero/);

  const invalidPrice = listingSchema.validate({ listing: { ...validListing, price: "not-money" } });
  assert.match(invalidPrice.error.details[0].message, /Price must be a number/);
});

test("Mongoose enforces the same bedroom, bathroom and area rules", async () => {
  const valid = new Listing({ ...validListing, owner: new mongoose.Types.ObjectId(), bedrooms: 2, bathrooms: 1.5, areaSqFt: 900 });
  await assert.doesNotReject(valid.validate());

  const invalid = new Listing({ ...validListing, owner: new mongoose.Types.ObjectId(), bedrooms: 2.5, bathrooms: 1.25, areaSqFt: 900.5 });
  await assert.rejects(invalid.validate(), (error) => {
    assert.equal(error.name, "ValidationError");
    assert.ok(error.errors.bedrooms);
    assert.ok(error.errors.bathrooms);
    assert.ok(error.errors.areaSqFt);
    return true;
  });
});

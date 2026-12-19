const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const User = require("../models/user.js");
const adminController = require("../controllers/admin.js");

const validListing = () =>
  new Listing({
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
    owner: new mongoose.Types.ObjectId(),
  });

async function withApprovalStubs({ listing, ownerExists = true }, callback) {
  const originalFindById = Listing.findById;
  const originalUserExists = User.exists;
  Listing.findById = async () => listing;
  User.exists = async () => (ownerExists ? { _id: listing.owner } : null);
  try {
    await callback();
  } finally {
    Listing.findById = originalFindById;
    User.exists = originalUserExists;
  }
}

function approvalRequest() {
  const messages = [];
  const redirects = [];
  return {
    req: {
      params: { id: new mongoose.Types.ObjectId().toString() },
      body: { status: "approved" },
      user: { _id: new mongoose.Types.ObjectId() },
      flash: (...args) => messages.push(args),
    },
    res: { redirect: (url) => redirects.push(url) },
    messages,
    redirects,
  };
}

test("approves a complete property with an existing owner", async () => {
  const listing = validListing();
  let saved = false;
  listing.save = async () => {
    saved = true;
    return listing;
  };
  const state = approvalRequest();

  await withApprovalStubs({ listing }, async () => {
    await adminController.updateApproval(state.req, state.res, assert.fail);
  });

  assert.equal(saved, true);
  assert.equal(listing.approvalStatus, "approved");
  assert.deepEqual(state.messages[0], ["success", "Property approved."]);
  assert.deepEqual(state.redirects, ["/admin/properties?status=pending"]);
});

test("does not approve an incomplete legacy property and flashes missing fields", async () => {
  const listing = new Listing({ title: "Legacy record", owner: new mongoose.Types.ObjectId() });
  let saved = false;
  listing.save = async () => {
    saved = true;
  };
  const state = approvalRequest();

  await withApprovalStubs({ listing }, async () => {
    await adminController.updateApproval(state.req, state.res, assert.fail);
  });

  assert.equal(saved, false);
  assert.equal(state.messages[0][0], "error");
  assert.match(state.messages[0][1], /title|description|price|location|owner account/i);
  assert.deepEqual(state.redirects, ["/admin/properties?status=pending"]);
});

test("does not approve a property whose owner reference has no user", async () => {
  const listing = validListing();
  let saved = false;
  listing.save = async () => {
    saved = true;
  };
  const state = approvalRequest();

  await withApprovalStubs({ listing, ownerExists: false }, async () => {
    await adminController.updateApproval(state.req, state.res, assert.fail);
  });

  assert.equal(saved, false);
  assert.match(state.messages[0][1], /owner account no longer exists/i);
  assert.deepEqual(state.redirects, ["/admin/properties?status=pending"]);
});

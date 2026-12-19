const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const Review = require("../models/review.js");
const reviewsController = require("../controllers/reviews.js");

async function withReviewStubs(listing, callback) {
  const originalFindById = Listing.findById;
  const originalReviewSave = Review.prototype.save;
  Listing.findById = async () => listing;
  Review.prototype.save = async function saveReview() {
    this._savedForTest = true;
    return this;
  };
  try {
    await callback();
  } finally {
    Listing.findById = originalFindById;
    Review.prototype.save = originalReviewSave;
  }
}

test("allows reviews only on approved properties", async () => {
  const listing = {
    _id: "approved-property",
    approvalStatus: "approved",
    reviews: [],
    save: async () => listing,
  };
  const redirects = [];

  await withReviewStubs(listing, async () => {
    await reviewsController.createReview(
      { params: { id: listing._id }, validatedReview: { rating: 5, comment: "Very helpful" }, user: { _id: new mongoose.Types.ObjectId() }, flash() {} },
      { redirect: (url) => redirects.push(url) },
    );
  });

  assert.equal(listing.reviews.length, 1);
  assert.deepEqual(redirects, ["/listings/approved-property"]);
});

for (const approvalStatus of ["pending", "rejected"]) {
  test(`rejects review submission for ${approvalStatus} properties`, async () => {
    const listing = { _id: `${approvalStatus}-property`, approvalStatus, reviews: [] };

    await withReviewStubs(listing, async () => {
      await assert.rejects(
        reviewsController.createReview(
          { params: { id: listing._id }, validatedReview: { rating: 5, comment: "Very helpful" }, user: { _id: new mongoose.Types.ObjectId() } },
          { redirect() {} },
        ),
        (error) => {
          assert.equal(error.statusCode, 400);
          assert.match(error.message, /only be submitted for approved properties/i);
          return true;
        },
      );
    });

    assert.equal(listing.reviews.length, 0);
  });
}

const Review = require('../models/review');
const Listing = require('../models/listing');
const ExpressError = require('../utils/ExpressError.js');

//Create
module.exports.createReview = async (req, res) => {
  let listing = await Listing.findById(req.params.id);
  if (!listing) throw new ExpressError(404, 'Property not found.');
  if (listing.approvalStatus !== 'approved') {
    throw new ExpressError(400, 'Reviews can only be submitted for approved properties.');
  }
  let newReview = new Review(req.validatedReview);
  newReview.author = req.user._id;

  listing.reviews.push(newReview);
  await newReview.save();

  await listing.save();
  req.flash('success', 'New Review Added');
  res.redirect(`/listings/${listing._id}`);
};

//Delete
module.exports.deleteReview = async (req, res) => {
  let { id, reviewId } = req.params;

  const listing = await Listing.findByIdAndUpdate(id, { $pull: { reviews: reviewId } });
  if (!listing) throw new ExpressError(404, 'Property not found.');
  await Review.findByIdAndDelete(reviewId);

  req.flash('success', 'Review Deleted');

  res.redirect(`/listings/${id}`);
};

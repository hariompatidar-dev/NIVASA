const Listing = require('../models/listing.js');
const Enquiry = require('../models/enquiry.js');
const ExpressError = require('../utils/ExpressError.js');
const { publicNivasaListingFilter } = require('../utils/listingVisibility.js');

module.exports.create = async (req, res, next) => {
  const listing = await Listing.findOne(publicNivasaListingFilter({ _id: req.params.id })).populate(
    'owner',
    'username',
  );
  if (!listing?.owner) return next(new ExpressError(404, 'Property not found.'));
  if (listing.isDemo)
    return next(new ExpressError(400, 'Demo properties do not accept enquiries.'));
  if (req.user?._id && listing.owner._id.equals(req.user._id)) {
    req.flash('error', 'You cannot send an enquiry about your own property.');
    return res.redirect(`/listings/${listing._id}`);
  }
  await Enquiry.create({
    ...req.validatedEnquiry,
    property: listing._id,
    buyer: req.user?._id,
    owner: listing.owner._id,
  });
  req.flash('success', 'Your enquiry has been sent to the property owner.');
  res.redirect(`/listings/${listing._id}`);
};

module.exports.index = async (req, res) => {
  const enquiries = await Enquiry.find({ owner: req.user._id })
    .sort({ createdAt: -1 })
    .populate('property', 'title location city listingType price');
  res.render('account/enquiries.ejs', { enquiries });
};

module.exports.updateStatus = async (req, res, next) => {
  const status = req.body.status;
  if (!['New', 'Contacted', 'Closed'].includes(status)) {
    return next(new ExpressError(400, 'Choose a valid enquiry status.'));
  }
  const enquiry = await Enquiry.findOneAndUpdate(
    { _id: req.params.id, owner: req.user._id },
    { status },
    { new: true, runValidators: true },
  );
  if (!enquiry) return next(new ExpressError(404, 'Enquiry not found.'));
  req.flash('success', 'Enquiry status updated.');
  res.redirect('/account/enquiries');
};

const Joi = require('joi');
const Listing = require('../models/listing.js');
const Favourite = require('../models/favourite.js');
const User = require('../models/user.js');
const ExpressError = require('../utils/ExpressError.js');
const { setUserRole } = require('../utils/adminRoles.js');
const { isNivasaProperty } = require('../utils/listingVisibility.js');
const {
  deleteListingAndCleanupImages,
  flashCloudinaryCleanupWarning,
} = require('../utils/cloudinaryAssets.js');

const approvalFieldLabels = {
  title: 'title',
  description: 'description',
  listingType: 'listing type',
  propertyType: 'property type',
  price: 'price',
  location: 'location',
  city: 'city',
  state: 'state',
  country: 'country',
  bedrooms: 'bedrooms',
  bathrooms: 'bathrooms',
  areaSqFt: 'area',
  owner: 'owner account',
};

const approvalValidationMessage = (error) => {
  const fields = Object.keys(error.errors || {}).map(
    (field) => approvalFieldLabels[field] || field,
  );
  return fields.length
    ? `Cannot approve this property. Complete or correct: ${fields.join(', ')}.`
    : 'Cannot approve this property. Complete all required property details.';
};

module.exports.dashboard = async (req, res) => {
  const pendingFilter = {
    $or: [{ approvalStatus: 'pending' }, { approvalStatus: { $exists: false } }],
  };
  const [users, properties, approved, pending, rejected] = await Promise.all([
    User.countDocuments({}),
    Listing.countDocuments({}),
    Listing.countDocuments({ approvalStatus: 'approved' }),
    Listing.countDocuments(pendingFilter),
    Listing.countDocuments({ approvalStatus: 'rejected' }),
  ]);
  res.render('admin/dashboard.ejs', { stats: { users, properties, approved, pending, rejected } });
};

module.exports.properties = async (req, res) => {
  const requestedStatus = ['pending', 'approved', 'rejected'].includes(req.query.status)
    ? req.query.status
    : 'all';
  const filter =
    requestedStatus === 'pending'
      ? { $or: [{ approvalStatus: 'pending' }, { approvalStatus: { $exists: false } }] }
      : requestedStatus === 'all'
        ? {}
        : { approvalStatus: requestedStatus };
  const listings = await Listing.find(filter)
    .sort({ createdAt: -1 })
    .populate('owner', 'username email');
  const listingRows = listings.map((listing) => ({
    ...listing.toObject(),
    isNivasaCompatible: isNivasaProperty(listing, { ownerExists: Boolean(listing.owner) }),
  }));
  res.render('admin/properties.ejs', { listings: listingRows, requestedStatus });
};

module.exports.updateApproval = async (req, res, next) => {
  const { error, value } = Joi.object({
    status: Joi.string().valid('pending', 'approved', 'rejected').required(),
  }).validate({ status: req.body?.status });
  if (error) {
    req.flash('error', 'Choose a valid property status.');
    return res.redirect('/admin/properties?status=pending');
  }

  const listing = await Listing.findById(req.params.id);
  if (!listing) return next(new ExpressError(404, 'Property not found.'));
  if (listing.owner?.equals(req.user._id)) {
    req.flash('error', 'You cannot moderate your own property.');
    return res.redirect('/admin/properties?status=pending');
  }
  if (value.status === 'approved') {
    listing.approvalStatus = 'approved';
    try {
      await listing.validate();
    } catch (validationError) {
      if (validationError.name !== 'ValidationError') throw validationError;
      req.flash('error', approvalValidationMessage(validationError));
      return res.redirect('/admin/properties?status=pending');
    }

    const ownerExists = listing.owner && (await User.exists({ _id: listing.owner }));
    if (!ownerExists) {
      req.flash(
        'error',
        'Cannot approve this property because its owner account no longer exists.',
      );
      return res.redirect('/admin/properties?status=pending');
    }
    await listing.save();
  } else {
    await Listing.findByIdAndUpdate(
      listing._id,
      {
        approvalStatus: value.status,
        ...(value.status !== 'approved' ? { isFeatured: false } : {}),
      },
      { new: true, runValidators: true },
    );
  }
  req.flash('success', `Property ${value.status}.`);
  res.redirect('/admin/properties?status=pending');
};

module.exports.toggleFeatured = async (req, res, next) => {
  const listing = await Listing.findById(req.params.id);
  if (!listing) return next(new ExpressError(404, 'Property not found.'));
  if (listing.approvalStatus !== 'approved') {
    return next(new ExpressError(400, 'Only approved properties can be featured.'));
  }
  listing.isFeatured = !listing.isFeatured;
  await Listing.findByIdAndUpdate(
    listing._id,
    { isFeatured: listing.isFeatured },
    { runValidators: true },
  );
  req.flash(
    'success',
    listing.isFeatured
      ? 'Property added to featured homes.'
      : 'Property removed from featured homes.',
  );
  res.redirect('/admin/properties?status=approved');
};

module.exports.deleteProperty = async (req, res, next) => {
  const snapshot = await Listing.findById(req.params.id);
  if (!snapshot) return next(new ExpressError(404, 'Property not found.'));
  const ownerExists = snapshot.owner && (await User.exists({ _id: snapshot.owner }));
  if (!isNivasaProperty(snapshot, { ownerExists: Boolean(ownerExists) })) {
    req.flash('error', 'This incomplete legacy record is protected from deletion.');
    return res.redirect('/admin/properties');
  }
  const deletion = await deleteListingAndCleanupImages(snapshot._id, snapshot);
  if (!deletion) return next(new ExpressError(404, 'Property not found.'));
  const listing = deletion.listing;
  flashCloudinaryCleanupWarning(req, deletion.cleanup);
  await Favourite.deleteMany({ property: listing._id });
  req.flash('success', 'Property deleted.');
  res.redirect('/admin/properties');
};

module.exports.users = async (req, res) => {
  const users = await User.find({}).select('username email role createdAt').sort({ createdAt: -1 });
  res.render('admin/users.ejs', { users });
};

module.exports.updateUserRole = async (req, res, next) => {
  const { error, value } = Joi.object({
    role: Joi.string().valid('user', 'admin').required(),
  }).validate({ role: req.body?.role });
  if (error) return next(new ExpressError(400, 'Choose a valid user role.'));
  if (req.user._id.equals(req.params.id)) {
    return next(new ExpressError(400, 'You cannot change your own administrator role.'));
  }
  await setUserRole(req.params.id, value.role);
  req.flash('success', 'User role updated.');
  res.redirect('/admin/users');
};

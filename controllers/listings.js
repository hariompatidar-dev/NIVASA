const Listing = require('../models/listing.js');
const Favourite = require('../models/favourite.js');
const ExpressError = require('../utils/ExpressError.js');
const { getFavouriteIds } = require('../utils/propertyCards.js');
const { getListingImages } = require('../utils/listingImages.js');
const {
  cleanupListingImages,
  deleteListingAndCleanupImages,
  flashCloudinaryCleanupWarning,
} = require('../utils/cloudinaryAssets.js');
const {
  PAGE_SIZE,
  normalizeFilters,
  buildListingFilter,
  sortFor,
  pageUrl,
} = require('../utils/listingSearch.js');
const {
  isNivasaProperty,
  publicNivasaListingFilter,
  publicNivasaListingPipeline,
} = require('../utils/listingVisibility.js');

module.exports.index = async (req, res) => {
  const filters = normalizeFilters(req.query);
  const searchFilter = buildListingFilter(filters);
  const pipeline = publicNivasaListingPipeline(searchFilter);
  const [listingDocuments, countResults, favouriteIds] = await Promise.all([
    Listing.aggregate([
      ...pipeline,
      { $sort: sortFor(filters.sort) },
      { $skip: (filters.page - 1) * PAGE_SIZE },
      { $limit: PAGE_SIZE },
    ]),
    Listing.aggregate([...pipeline, { $count: 'total' }]),
    getFavouriteIds(req.user?._id),
  ]);
  const listings = await Listing.populate(listingDocuments, { path: 'owner', select: 'username' });
  const total = countResults[0]?.total || 0;
  const totalPages = Math.ceil(total / PAGE_SIZE);
  res.render('listings/index.ejs', {
    listings,
    filters,
    favouriteIds,
    total,
    totalPages,
    previousUrl: filters.page > 1 ? pageUrl(filters, filters.page - 1) : null,
    nextUrl: filters.page < totalPages ? pageUrl(filters, filters.page + 1) : null,
  });
};

module.exports.renderNewForm = (req, res) => {
  res.render('listings/new.ejs');
};

module.exports.showListing = async (req, res, next) => {
  const listing = await Listing.findById(req.params.id)
    .populate({ path: 'reviews', populate: { path: 'author', select: 'username' } })
    .populate('owner', 'username');
  if (!listing) return next(new ExpressError(404, 'Property not found.'));

  const isOwner = req.user?._id && listing.owner?._id?.equals(req.user._id);
  if (
    (listing.approvalStatus !== 'approved' ||
      !isNivasaProperty(listing, { ownerExists: Boolean(listing.owner) })) &&
    !isOwner &&
    req.user?.role !== 'admin'
  ) {
    req.flash('error', 'This property is not available to view yet.');
    return res.redirect('/listings');
  }
  const favourite = req.user
    ? await Favourite.exists({ user: req.user._id, property: listing._id })
    : false;
  res.render('listings/show.ejs', {
    listing,
    propertyImages: getListingImages(listing),
    isFavourite: Boolean(favourite),
    isOwner: Boolean(isOwner),
  });
};

module.exports.createListing = async (req, res) => {
  const images = (req.files || []).map((file) => ({ url: file.path, filename: file.filename }));
  const newListing = new Listing({
    ...req.validatedListing,
    owner: req.user._id,
    images,
    image: images[0],
    approvalStatus: 'pending',
  });
  await newListing.save();
  req.flash('success', 'Property submitted. It will appear publicly after approval.');
  res.redirect(`/listings/${newListing._id}`);
};

module.exports.renderEditForm = (req, res) => {
  const listing = res.locals.authorizedListing;
  res.render('listings/edit.ejs', { listing, propertyImages: getListingImages(listing) });
};

module.exports.updateListing = async (req, res) => {
  const listing = res.locals.authorizedListing;
  const previousImages = [
    ...(Array.isArray(listing.images) ? listing.images : []),
    listing.image,
  ].filter(Boolean);
  Object.assign(listing, req.validatedListing);
  if (req.files?.length) {
    listing.images = req.files.map((file) => ({ url: file.path, filename: file.filename }));
    listing.image = listing.images[0];
  }
  listing.approvalStatus = 'pending';
  listing.isFeatured = false;
  await listing.save();
  if (req.files?.length) {
    const cleanup = await cleanupListingImages({ images: previousImages });
    flashCloudinaryCleanupWarning(req, cleanup);
  }
  req.flash('success', 'Property updated and sent for approval.');
  res.redirect(`/listings/${listing._id}`);
};

module.exports.deleteListing = async (req, res) => {
  const listing = res.locals.authorizedListing;
  if (!isNivasaProperty(listing, { ownerExists: Boolean(req.user?._id) })) {
    req.flash('error', 'This incomplete legacy record is protected from deletion.');
    return res.redirect('/account/properties');
  }
  const deletion = await deleteListingAndCleanupImages(listing._id, listing);
  if (!deletion) throw new ExpressError(404, 'Property not found.');
  flashCloudinaryCleanupWarning(req, deletion.cleanup);
  await Favourite.deleteMany({ property: listing._id });
  req.flash('success', 'Property deleted.');
  res.redirect('/account/properties');
};

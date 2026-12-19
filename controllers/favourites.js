const Listing = require('../models/listing.js');
const Favourite = require('../models/favourite.js');
const ExpressError = require('../utils/ExpressError.js');
const { publicNivasaListingFilter } = require('../utils/listingVisibility.js');

module.exports.index = async (req, res) => {
  const saved = await Favourite.find({ user: req.user._id })
    .sort({ createdAt: -1 })
    .populate({
      path: 'property',
      match: publicNivasaListingFilter(),
      populate: { path: 'owner', select: 'username' },
    });
  const listings = saved.map((favourite) => favourite.property).filter((listing) => listing?.owner);
  res.render('account/favourites.ejs', {
    listings,
    favouriteIds: listings.map((listing) => listing._id),
  });
};

module.exports.add = async (req, res, next) => {
  const listing = await Listing.findOne(publicNivasaListingFilter({ _id: req.params.id })).populate(
    'owner',
    'username',
  );
  if (!listing?.owner) return next(new ExpressError(404, 'Property not found.'));
  try {
    await Favourite.updateOne(
      { user: req.user._id, property: listing._id },
      { $setOnInsert: { user: req.user._id, property: listing._id } },
      { upsert: true },
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  req.flash('success', 'Property saved to your favourites.');
  res.redirect(`/listings/${listing._id}`);
};

module.exports.remove = async (req, res) => {
  await Favourite.deleteOne({ user: req.user._id, property: req.params.id });
  req.flash('success', 'Property removed from your favourites.');
  let destination = '/favorites';
  try {
    const referer = new URL(req.get('referer'));
    if (
      referer.origin === `${req.protocol}://${req.get('host')}` &&
      referer.pathname.startsWith('/') &&
      !referer.pathname.startsWith('//')
    ) {
      destination = `${referer.pathname}${referer.search}`;
    }
  } catch {
    /* Use the saved properties page when there is no same-origin return URL. */
  }
  res.redirect(destination);
};

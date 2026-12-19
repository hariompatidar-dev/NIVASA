const crypto = require('crypto');
const Listing = require('./models/listing.js');
const Review = require('./models/review.js');
const ExpressError = require('./utils/ExpressError.js');
const { listingSchema, enquirySchema, reviewSchema } = require('./schema.js');
const { csrfTokenMatches } = require('./utils/csrf.js');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

module.exports.isLoggedIn = (req, res, next) => {
  if (req.isAuthenticated?.()) return next();
  if (req.method === 'GET') req.session.redirectUrl = req.originalUrl;
  req.flash('error', 'Sign in to continue.');
  return res.redirect('/login');
};

module.exports.saveRedirectUrl = (req, res, next) => {
  const destination = req.session.redirectUrl;
  res.locals.redirectUrl =
    typeof destination === 'string' && destination.startsWith('/') && !destination.startsWith('//')
      ? destination
      : '/listings';
  next();
};

module.exports.isOwner = async (req, res, next) => {
  const listing = await Listing.findById(req.params.id);
  if (!listing) return next(new ExpressError(404, 'Property not found.'));
  if (!req.user?._id || !listing.owner?.equals(req.user._id)) {
    return next(new ExpressError(403, 'You do not have access to this property.'));
  }
  res.locals.authorizedListing = listing;
  next();
};

module.exports.isAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    return next(new ExpressError(403, 'Administrator access is required.'));
  }
  next();
};

module.exports.setCsrfToken = (req, res, next) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  res.locals.csrfToken = req.session.csrfToken;
  next();
};

module.exports.csrfTokenMatches = csrfTokenMatches;

module.exports.verifyCsrfToken = (req, res, next) => {
  if (!module.exports.csrfTokenMatches(req.session?.csrfToken, req.body?._csrf)) {
    return next(new ExpressError(403, 'Your form session expired. Reload the page and try again.'));
  }
  next();
};

module.exports.csrfProtection = (req, res, next) => {
  if (!MUTATING_METHODS.has(req.method)) return next();
  // Multer parses multipart fields inside the route, so those routes verify after upload.array().
  if (req.is('multipart/form-data')) return next();
  return module.exports.verifyCsrfToken(req, res, next);
};

module.exports.validateListing = (req, res, next) => {
  const { error, value } = listingSchema.validate(
    { listing: req.body?.listing },
    { abortEarly: false },
  );
  if (error) {
    const message = error.details.map((detail) => detail.message).join('; ');
    return next(new ExpressError(400, message));
  }
  req.validatedListing = value.listing;
  next();
};

module.exports.validateEnquiry = (req, res, next) => {
  const { error, value } = enquirySchema.validate(
    { enquiry: req.body?.enquiry },
    {
      abortEarly: false,
    },
  );
  if (error) {
    const message = error.details.map((detail) => detail.message).join('; ');
    return next(new ExpressError(400, message));
  }
  req.validatedEnquiry = value.enquiry;
  next();
};

module.exports.validateReview = (req, res, next) => {
  const { error, value } = reviewSchema.validate(
    { review: req.body?.review },
    { abortEarly: false },
  );
  if (error) {
    const message = error.details.map((detail) => detail.message).join('; ');
    return next(new ExpressError(400, message));
  }
  req.validatedReview = value.review;
  next();
};

module.exports.isReviewAuthor = async (req, res, next) => {
  const [listing, review] = await Promise.all([
    Listing.findById(req.params.id).select('reviews'),
    Review.findById(req.params.reviewId),
  ]);
  if (!listing || !review || !listing.reviews.some((id) => id.equals(review._id))) {
    return next(new ExpressError(404, 'Review not found.'));
  }
  if (!review.author?.equals(req.user?._id)) {
    return next(new ExpressError(403, 'You do not have access to this review.'));
  }
  next();
};

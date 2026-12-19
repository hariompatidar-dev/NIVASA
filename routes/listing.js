const express = require('express');
const multer = require('multer');
const path = require('path');
const router = express.Router();
const wrapAsync = require('../utils/wrapAsync.js');
const { isLoggedIn, isOwner, validateListing, verifyCsrfToken } = require('../authMiddleware.js');
const listingController = require('../controllers/listings.js');
const ExpressError = require('../utils/ExpressError.js');
const {
  markPropertyUploadsComplete,
  cleanupUploadedAssetsOnError,
  createManagedCloudinaryStorage,
} = require('../utils/cloudinaryAssets.js');
const cloudinaryStorage = require('../cloudConfig.js').storage;
const {
  markPropertyUploadError,
  propertyUploadCategory,
} = require('../utils/propertyUploadErrors.js');

const PROPERTY_IMAGE_FIELD = 'listing[images]';
const MAX_PROPERTY_IMAGES = 8;

const allowedMimeTypes = new Map([
  ['image/jpeg', new Set(['.jpg', '.jpeg'])],
  ['image/png', new Set(['.png'])],
  ['image/webp', new Set(['.webp'])],
]);

const upload = multer({
  storage: createManagedCloudinaryStorage(cloudinaryStorage),
  limits: { fileSize: 8 * 1024 * 1024, files: MAX_PROPERTY_IMAGES, fields: 20, parts: 30 },
  fileFilter(req, file, callback) {
    const extensions = allowedMimeTypes.get(file.mimetype);
    const extension = path.extname(file.originalname).toLowerCase();
    if (!extensions?.has(extension)) {
      return callback(new ExpressError(400, 'Upload JPG, PNG or WebP property images.'));
    }
    // The CSRF field must arrive before the first file so rejected requests never reach Cloudinary.
    if (
      !require('../authMiddleware.js').csrfTokenMatches(req.session?.csrfToken, req.body?._csrf)
    ) {
      return callback(
        new ExpressError(403, 'Your form session expired. Reload the page and try again.'),
      );
    }
    callback(null, true);
  },
});

const uploadPropertyImages = upload.array(PROPERTY_IMAGE_FIELD, MAX_PROPERTY_IMAGES);

function receivePropertyImages(req, res, next) {
  req.propertyUploadWorkflow = true;
  uploadPropertyImages(req, res, (error) => {
    if (error && !propertyUploadCategory(error)) {
      const category =
        error.name === 'MulterError'
          ? 'multipart-validation'
          : Number(error.statusCode || error.status) >= 400 &&
              Number(error.statusCode || error.status) < 500
            ? 'upload-validation'
            : 'cloudinary-provider';
      markPropertyUploadError(error, category);
    }
    next(error);
  });
}

router.get('/buy', (req, res) => res.redirect('/listings?listingType=sale'));
router.get('/rent', (req, res) => res.redirect('/listings?listingType=rent'));

router
  .route('/')
  .get(wrapAsync(listingController.index))
  .post(
    isLoggedIn,
    receivePropertyImages,
    markPropertyUploadsComplete,
    verifyCsrfToken,
    validateListing,
    wrapAsync(listingController.createListing),
    cleanupUploadedAssetsOnError,
  );

router.get('/new', isLoggedIn, listingController.renderNewForm);
router.get('/:id/edit', isLoggedIn, isOwner, listingController.renderEditForm);

router
  .route('/:id')
  .get(wrapAsync(listingController.showListing))
  .put(
    isLoggedIn,
    isOwner,
    receivePropertyImages,
    markPropertyUploadsComplete,
    verifyCsrfToken,
    validateListing,
    wrapAsync(listingController.updateListing),
    cleanupUploadedAssetsOnError,
  )
  .delete(isLoggedIn, isOwner, wrapAsync(listingController.deleteListing));

module.exports = router;
module.exports.propertyImageUploadMiddleware = receivePropertyImages;
module.exports.propertyImageField = PROPERTY_IMAGE_FIELD;

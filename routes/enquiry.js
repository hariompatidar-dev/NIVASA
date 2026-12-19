const express = require('express');
const router = express.Router();
const wrapAsync = require('../utils/wrapAsync.js');
const { isLoggedIn, validateEnquiry } = require('../authMiddleware.js');
const enquiryController = require('../controllers/enquiries.js');

router.post('/listings/:id/enquiries', validateEnquiry, wrapAsync(enquiryController.create));
router.get('/account/enquiries', isLoggedIn, wrapAsync(enquiryController.index));
router.patch('/account/enquiries/:id', isLoggedIn, wrapAsync(enquiryController.updateStatus));

module.exports = router;

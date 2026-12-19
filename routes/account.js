const express = require('express');
const router = express.Router();
const wrapAsync = require('../utils/wrapAsync.js');
const { isLoggedIn } = require('../authMiddleware.js');
const accountController = require('../controllers/account.js');

router.get('/', isLoggedIn, wrapAsync(accountController.dashboard));
router.get('/properties', isLoggedIn, wrapAsync(accountController.properties));

module.exports = router;

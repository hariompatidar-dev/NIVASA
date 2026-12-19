const express = require('express');
const router = express.Router();
const wrapAsync = require('../utils/wrapAsync.js');
const { isLoggedIn } = require('../authMiddleware.js');
const favouritesController = require('../controllers/favourites.js');

router.get('/favorites', isLoggedIn, wrapAsync(favouritesController.index));
router.post('/listings/:id/favorite', isLoggedIn, wrapAsync(favouritesController.add));
router.delete('/listings/:id/favorite', isLoggedIn, wrapAsync(favouritesController.remove));

module.exports = router;

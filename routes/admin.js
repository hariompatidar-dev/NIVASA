const express = require('express');
const router = express.Router();
const wrapAsync = require('../utils/wrapAsync.js');
const { isLoggedIn, isAdmin } = require('../authMiddleware.js');
const adminController = require('../controllers/admin.js');

router.use(isLoggedIn, isAdmin);
router.get('/', wrapAsync(adminController.dashboard));
router.get('/properties', wrapAsync(adminController.properties));
router.patch('/properties/:id', wrapAsync(adminController.updateApproval));
router.patch('/properties/:id/featured', wrapAsync(adminController.toggleFeatured));
router.delete('/properties/:id', wrapAsync(adminController.deleteProperty));
router.get('/users', wrapAsync(adminController.users));
router.patch('/users/:id/role', wrapAsync(adminController.updateUserRole));

module.exports = router;

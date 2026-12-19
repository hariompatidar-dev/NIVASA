const Listing = require('../models/listing.js');
const Favourite = require('../models/favourite.js');
const Enquiry = require('../models/enquiry.js');

module.exports.dashboard = async (req, res) => {
  const [properties, savedProperties, enquiries] = await Promise.all([
    Listing.countDocuments({ owner: req.user._id }),
    Favourite.countDocuments({ user: req.user._id }),
    Enquiry.countDocuments({ owner: req.user._id, status: 'New' }),
  ]);
  res.render('account/dashboard.ejs', { properties, savedProperties, enquiries });
};

module.exports.properties = async (req, res) => {
  const listings = await Listing.find({ owner: req.user._id }).sort({ updatedAt: -1 });
  res.render('account/properties.ejs', { listings });
};

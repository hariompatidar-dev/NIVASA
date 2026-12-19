const Joi = require("joi");

const bedroomsField = Joi.number().integer().min(0).max(100).optional().empty("").messages({
  "number.base": "Bedrooms must be a whole number between 0 and 100.",
  "number.integer": "Bedrooms must be a whole number.",
  "number.min": "Bedrooms cannot be negative.",
  "number.max": "Bedrooms cannot exceed 100.",
});
const bathroomsField = Joi.number().multiple(0.5).min(0).max(100).optional().empty("").messages({
  "number.base": "Bathrooms must be a number in 0.5 increments.",
  "number.multiple": "Bathrooms must use 0.5 increments.",
  "number.min": "Bathrooms cannot be negative.",
  "number.max": "Bathrooms cannot exceed 100.",
});
const areaField = Joi.number().integer().min(1).max(100000000).optional().empty("").messages({
  "number.base": "Area must be a positive whole number of square feet.",
  "number.integer": "Area must be a whole number of square feet.",
  "number.min": "Area must be greater than zero.",
  "number.max": "Area cannot exceed 100,000,000 square feet.",
});
const latitudeField = Joi.number().min(-90).max(90).optional().empty("").messages({
  "number.base": "Latitude must be a number between -90 and 90.",
  "number.min": "Latitude cannot be less than -90.",
  "number.max": "Latitude cannot exceed 90.",
});
const longitudeField = Joi.number().min(-180).max(180).optional().empty("").messages({
  "number.base": "Longitude must be a number between -180 and 180.",
  "number.min": "Longitude cannot be less than -180.",
  "number.max": "Longitude cannot exceed 180.",
});

module.exports.listingSchema = Joi.object({
  listing: Joi.object({
    title: Joi.string().trim().min(4).max(120).required(),
    description: Joi.string().trim().min(20).max(5000).required(),
    listingType: Joi.string().valid("sale", "rent").required(),
    propertyType: Joi.string()
      .valid("Apartment", "Independent House", "Villa", "Plot / Land", "Commercial Property")
      .required(),
    currency: Joi.string().valid(...require("./utils/currency").currencies).empty(""),
    areaUnit: Joi.string().valid("sqft", "sqm"),
    price: Joi.number().min(1).max(100000000000).required().messages({
      "number.base": "Price must be a number.",
      "number.min": "Price must be greater than zero.",
      "number.max": "Price cannot exceed 100,000,000,000.",
    }),
    location: Joi.string().trim().min(2).max(160).required(),
    city: Joi.string().trim().min(2).max(100).required(),
    state: Joi.string().trim().min(2).max(100).required(),
    country: Joi.string().trim().min(2).max(100).required(),
    bedrooms: bedroomsField,
    bathrooms: bathroomsField,
    areaSqFt: areaField,
    latitude: latitudeField,
    longitude: longitudeField,
    furnishingStatus: Joi.string().valid("Furnished", "Semi-furnished", "Unfurnished").optional().empty(""),
  }).and("latitude", "longitude").required(),
}).required();

module.exports.enquirySchema = Joi.object({
  enquiry: Joi.object({
    name: Joi.string().trim().min(2).max(100).required(),
    email: Joi.string().trim().email({ tlds: { allow: false } }).max(254).required(),
    phone: Joi.string().trim().pattern(/^[+\d().\s-]{7,30}$/).required(),
    message: Joi.string().trim().min(10).max(3000).required(),
  }).required(),
}).required();

module.exports.reviewSchema = Joi.object({
  review: Joi.object({
    rating: Joi.number().required().min(1).max(5),
    comment: Joi.string().trim().min(2).max(1500).required(),
  }).required(),
}).required();

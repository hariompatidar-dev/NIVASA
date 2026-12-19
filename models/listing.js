const mongoose = require("mongoose");

const imageSchema = new mongoose.Schema(
  {
    filename: { type: String, trim: true },
    url: { type: String, trim: true },
  },
  { _id: false },
);

const listingSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, trim: true, maxlength: 5000 },
    listingType: {
      type: String,
      enum: ["sale", "rent"],
      required: true,
      index: true,
    },
    propertyType: {
      type: String,
      enum: ["Apartment", "Independent House", "Villa", "Plot / Land", "Commercial Property"],
      required: true,
      index: true,
    },
    currency: { type: String, enum: require("../utils/currency").currencies, default: "INR" },
    areaUnit: { type: String, enum: ["sqft", "sqm"], default: "sqft" },
    isDemo: { type: Boolean, immutable: true },
    demoSeedKey: { type: String, immutable: true },
    locationApproximate: Boolean,
    price: { type: Number, required: true, min: 1, index: true },
    location: { type: String, required: true, trim: true, maxlength: 160, index: true },
    city: { type: String, required: true, trim: true, maxlength: 100, index: true },
    state: { type: String, required: true, trim: true, maxlength: 100 },
    country: { type: String, required: true, trim: true, maxlength: 100 },
    latitude: { type: Number, min: -90, max: 90 },
    longitude: { type: Number, min: -180, max: 180 },
    bedrooms: {
      type: Number,
      min: 0,
      max: 100,
      validate: { validator: Number.isInteger, message: "Bedrooms must be a whole number." },
    },
    bathrooms: {
      type: Number,
      min: 0,
      max: 100,
      validate: {
        validator: (value) => Number.isInteger(value * 2),
        message: "Bathrooms must use 0.5 increments.",
      },
    },
    areaSqFt: {
      type: Number,
      min: 1,
      max: 100000000,
      validate: { validator: Number.isInteger, message: "Area must be a whole number of square feet." },
    },
    furnishingStatus: {
      type: String,
      enum: ["Furnished", "Semi-furnished", "Unfurnished"],
    },
    // Keep the original image field so older Wanderlust records remain readable.
    image: imageSchema,
    images: { type: [imageSchema], default: [] },
    reviews: [{ type: mongoose.Schema.Types.ObjectId, ref: "Review" }],
    owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    isFeatured: { type: Boolean, default: false, index: true },
    approvalStatus: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
  },
  { timestamps: true },
);

listingSchema.index({ approvalStatus: 1, listingType: 1, createdAt: -1 });
listingSchema.index({ approvalStatus: 1, city: 1, price: 1 });
listingSchema.index({ title: "text", location: "text", city: "text" });

listingSchema.pre("validate", function validateCoordinatePair() {
  const hasLatitude = this.latitude !== undefined && this.latitude !== null;
  const hasLongitude = this.longitude !== undefined && this.longitude !== null;
  if (hasLatitude !== hasLongitude) {
    this.invalidate(hasLatitude ? "longitude" : "latitude", "Latitude and longitude must be provided together.");
  }
});

listingSchema.post("findOneAndDelete", async (listing) => {
  if (listing?.reviews?.length) {
    const Review = mongoose.model("Review");
    await Review.deleteMany({ _id: { $in: listing.reviews } });
  }
});

module.exports = mongoose.model("Listing", listingSchema);

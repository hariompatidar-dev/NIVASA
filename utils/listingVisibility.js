const LISTING_TYPES = new Set(["sale", "rent"]);
const PROPERTY_TYPES = new Set([
  "Apartment",
  "Independent House",
  "Villa",
  "Plot / Land",
  "Commercial Property",
]);
const FURNISHING_STATUSES = new Set(["Furnished", "Semi-furnished", "Unfurnished"]);
const REQUIRED_TEXT_LIMITS = {
  title: { minimum: 4, maximum: 120 },
  description: { minimum: 20, maximum: 5000 },
  location: { minimum: 2, maximum: 160 },
  city: { minimum: 2, maximum: 100 },
  state: { minimum: 2, maximum: 100 },
  country: { minimum: 2, maximum: 100 },
};

function isValidText(value, { minimum, maximum }) {
  const length = typeof value === "string" ? value.trim().length : 0;
  return length >= minimum && length <= maximum;
}

function isObjectIdValue(value) {
  return Boolean(value && typeof value.toHexString === "function");
}

function getNivasaListingIssues(listing, { ownerExists } = {}) {
  const issues = [];
  for (const [field, constraints] of Object.entries(REQUIRED_TEXT_LIMITS)) {
    if (!isValidText(listing?.[field], constraints)) issues.push(field);
  }
  if (!LISTING_TYPES.has(listing?.listingType)) issues.push("listingType");
  if (!PROPERTY_TYPES.has(listing?.propertyType)) issues.push("propertyType");
  if (!Number.isFinite(listing?.price) || listing.price < 1 || listing.price > 100000000000) {
    issues.push("price");
  }

  const ownerIsPresent = ownerExists ?? (isObjectIdValue(listing?.owner) || Boolean(listing?.owner?._id));
  if (!listing?.owner || !ownerIsPresent) issues.push("owner");

  if (listing?.bedrooms !== undefined && listing.bedrooms !== null) {
    if (!Number.isInteger(listing.bedrooms) || listing.bedrooms < 0 || listing.bedrooms > 100) {
      issues.push("bedrooms");
    }
  } else if (listing?.bedrooms === null) {
    issues.push("bedrooms");
  }

  if (listing?.bathrooms !== undefined && listing.bathrooms !== null) {
    if (
      !Number.isFinite(listing.bathrooms) ||
      !Number.isInteger(listing.bathrooms * 2) ||
      listing.bathrooms < 0 ||
      listing.bathrooms > 100
    ) {
      issues.push("bathrooms");
    }
  } else if (listing?.bathrooms === null) {
    issues.push("bathrooms");
  }

  if (listing?.areaSqFt !== undefined && listing.areaSqFt !== null) {
    if (!Number.isInteger(listing.areaSqFt) || listing.areaSqFt < 1 || listing.areaSqFt > 100000000) {
      issues.push("areaSqFt");
    }
  } else if (listing?.areaSqFt === null) {
    issues.push("areaSqFt");
  }

  if (
    listing?.furnishingStatus !== undefined &&
    !FURNISHING_STATUSES.has(listing.furnishingStatus)
  ) {
    issues.push("furnishingStatus");
  }

  return [...new Set(issues)];
}

function isNivasaProperty(listing, options) {
  return getNivasaListingIssues(listing, options).length === 0;
}

const optionalNumberQuery = (field, { minimum, maximum, modulus }) => ({
  $or: [
    { [field]: { $exists: false } },
    {
      [field]: {
        $type: "number",
        $gte: minimum,
        $lte: maximum,
        $mod: [modulus, 0],
      },
    },
  ],
});

function optionalHalfStepNumberQuery(field, { minimum, maximum }) {
  const fieldPath = `$${field}`;
  const isNumber = { $isNumber: fieldPath };
  const safeNumericValue = { $cond: [isNumber, fieldPath, 0] };

  return {
    $or: [
      { [field]: { $exists: false } },
      {
        $and: [
          { [field]: { $type: "number", $gte: minimum, $lte: maximum } },
          {
            $expr: {
              $and: [
                isNumber,
                { $eq: [{ $mod: [{ $multiply: [safeNumericValue, 2] }, 1] }, 0] },
              ],
            },
          },
        ],
      },
    ],
  };
}

function publicNivasaListingFilter(extra = {}) {
  const clauses = [
    { approvalStatus: "approved" },
    ...Object.entries(REQUIRED_TEXT_LIMITS).map(([field, { minimum, maximum }]) => ({
      [field]: {
        $type: "string",
        $regex: new RegExp(`^\\S[\\s\\S]{${minimum - 2},${maximum - 2}}\\S$`),
      },
    })),
    { listingType: { $in: [...LISTING_TYPES] } },
    { propertyType: { $in: [...PROPERTY_TYPES] } },
    { price: { $type: "number", $gte: 1, $lte: 100000000000 } },
    { owner: { $type: "objectId" } },
    optionalNumberQuery("bedrooms", { minimum: 0, maximum: 100, modulus: 1 }),
    optionalHalfStepNumberQuery("bathrooms", { minimum: 0, maximum: 100 }),
    optionalNumberQuery("areaSqFt", { minimum: 1, maximum: 100000000, modulus: 1 }),
    {
      $or: [
        { furnishingStatus: { $exists: false } },
        { furnishingStatus: { $in: [...FURNISHING_STATUSES] } },
      ],
    },
  ];
  if (Object.keys(extra).length) clauses.push(extra);
  return { $and: clauses };
}

function publicNivasaListingPipeline(extra = {}, userCollection = "users") {
  return [
    { $match: publicNivasaListingFilter(extra) },
    {
      $lookup: {
        from: userCollection,
        localField: "owner",
        foreignField: "_id",
        as: "_publicOwner",
      },
    },
    { $match: { "_publicOwner.0": { $exists: true } } },
    { $project: { _publicOwner: 0 } },
  ];
}

module.exports = {
  LISTING_TYPES,
  PROPERTY_TYPES,
  FURNISHING_STATUSES,
  getNivasaListingIssues,
  isNivasaProperty,
  publicNivasaListingFilter,
  publicNivasaListingPipeline,
};

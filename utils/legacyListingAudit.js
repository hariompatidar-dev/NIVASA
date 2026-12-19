const { getNivasaListingIssues } = require("./listingVisibility.js");

const REQUIRED_PROPERTY_FIELDS = new Set([
  "title",
  "description",
  "listingType",
  "propertyType",
  "price",
  "location",
  "city",
  "state",
  "country",
  "owner",
]);

function objectIdString(value) {
  return value && typeof value.toHexString === "function" ? value.toHexString() : null;
}

function statusName(value) {
  return value === undefined || value === null || value === "" ? "missing" : String(value);
}

function buildLegacyListingReport(records, existingOwnerIds = new Set()) {
  const ownerIds = existingOwnerIds instanceof Set ? existingOwnerIds : new Set(existingOwnerIds);
  const statusCounts = { approved: 0, pending: 0, rejected: 0, missing: 0, other: 0 };
  const recordReports = records.map((record) => {
    const status = statusName(record.approvalStatus);
    if (Object.hasOwn(statusCounts, status)) statusCounts[status] += 1;
    else statusCounts.other += 1;

    const ownerId = objectIdString(record.owner);
    const ownerReference = !record.owner
      ? "missing"
      : !ownerId || !ownerIds.has(ownerId)
        ? "invalid"
        : "valid";
    const issues = getNivasaListingIssues(record, { ownerExists: ownerReference === "valid" });
    const unsafeApprovalState =
      (status === "approved" && issues.length > 0) ||
      !["approved", "pending", "rejected", "missing"].includes(status);
    return {
      id: String(record._id),
      status,
      ownerReference,
      missingRequiredFields: issues.filter((field) => REQUIRED_PROPERTY_FIELDS.has(field)),
      invalidFields: issues.filter((field) => !REQUIRED_PROPERTY_FIELDS.has(field)),
      validationIssues: issues,
      suitableForManualReview: issues.length === 0,
      unsafeApprovalState,
    };
  });

  const missingOwners = recordReports.filter((record) => record.ownerReference === "missing").length;
  const invalidOwners = recordReports.filter((record) => record.ownerReference === "invalid").length;
  return {
    totalListings: records.length,
    approvalStatusCounts: statusCounts,
    missingApprovalStatus: statusCounts.missing,
    recordsWithUnsafeApprovalState: recordReports.filter((record) => record.unsafeApprovalState).length,
    recordsMissingRequiredFields: recordReports.filter((record) => record.missingRequiredFields.length).length,
    recordsWithMissingOwnerReference: missingOwners,
    recordsWithInvalidOwnerReference: invalidOwners,
    recordsWithMissingOrInvalidOwnerReference: missingOwners + invalidOwners,
    recordsPotentiallySuitableForManualReview: recordReports.filter(
      (record) => record.suitableForManualReview,
    ).length,
    records: recordReports,
  };
}

async function collectExistingOwnerIds(records, userCollection) {
  const ownerIds = new Map();
  for (const record of records) {
    const id = objectIdString(record.owner);
    if (id) ownerIds.set(id, record.owner);
  }

  const existingIds = new Set();
  const ids = [...ownerIds.values()];
  for (let index = 0; index < ids.length; index += 500) {
    const users = await userCollection
      .find({ _id: { $in: ids.slice(index, index + 500) } }, { projection: { _id: 1 } })
      .toArray();
    for (const user of users) {
      const id = objectIdString(user._id);
      if (id) existingIds.add(id);
    }
  }
  return existingIds;
}

async function runLegacyListingAudit({ listingCollection, userCollection }) {
  const records = await listingCollection.find({}).toArray();
  const ownerIds = await collectExistingOwnerIds(records, userCollection);
  return buildLegacyListingReport(records, ownerIds);
}

module.exports = {
  buildLegacyListingReport,
  runLegacyListingAudit,
};

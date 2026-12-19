const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getNivasaListingIssues,
  publicNivasaListingFilter,
} = require("../utils/listingVisibility.js");

test("bathroom validation matches the supported optional half-step rule", () => {
  for (const bathrooms of [0, 0.5, 1, 1.5, 2, 99.5, 100]) {
    assert.equal(getNivasaListingIssues({ bathrooms }, { ownerExists: true }).includes("bathrooms"), false);
  }
  assert.equal(getNivasaListingIssues({}, { ownerExists: true }).includes("bathrooms"), false);

  for (const bathrooms of [null, "1.5", [1.5], 1.25, -0.5, 100.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(getNivasaListingIssues({ bathrooms }, { ownerExists: true }).includes("bathrooms"), true);
  }
});

test("public bathroom filter uses guarded numeric modulo with a non-zero integer divisor", () => {
  const filter = publicNivasaListingFilter();
  const bathrooms = filter.$and.find((clause) => clause.$or?.some((item) => item.bathrooms));

  assert.deepEqual(bathrooms.$or[0], { bathrooms: { $exists: false } });
  assert.deepEqual(bathrooms.$or[1].$and[0], {
    bathrooms: { $type: "number", $gte: 0, $lte: 100 },
  });

  const expression = bathrooms.$or[1].$and[1].$expr.$and;
  assert.deepEqual(expression[0], { $isNumber: "$bathrooms" });
  const equality = expression[1].$eq;
  const modulo = equality[0].$mod;
  const multiplication = modulo[0].$multiply;
  assert.deepEqual(multiplication[0].$cond, [{ $isNumber: "$bathrooms" }, "$bathrooms", 0]);
  assert.equal(multiplication[1], 2);
  assert.equal(modulo[1], 1);
  assert.equal(equality[1], 0);
});

test("public property filter retains approval, required field and owner visibility guards", () => {
  const filter = publicNivasaListingFilter();

  assert.ok(filter.$and.some((clause) => clause.approvalStatus === "approved"));
  assert.ok(filter.$and.some((clause) => clause.listingType?.$in?.includes("sale")));
  assert.ok(filter.$and.some((clause) => clause.propertyType?.$in?.includes("Apartment")));
  assert.ok(filter.$and.some((clause) => clause.owner?.$type === "objectId"));
});

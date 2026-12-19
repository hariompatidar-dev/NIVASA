const test = require("node:test");
const assert = require("node:assert/strict");
const {
  TEST_DATABASE_NAME,
  MAX_TEST_COLLECTION_NAME_BYTES,
  assertTestMongoUri,
  getTestMongoUri,
  assertTestCollectionName,
  makeTemporaryCollectionName,
} = require("../utils/mongoTestConfig.js");

test("MongoDB integration URI validation permits only nivasa_test without exposing credentials", () => {
  const uri = "mongodb://test-user:test-secret@localhost:27017/nivasa_test?retryWrites=true";
  assert.equal(assertTestMongoUri(uri), uri);
  assert.equal(getTestMongoUri({ MONGODB_TEST_URI: uri }), uri);
  assert.equal(getTestMongoUri({}), null);
  assert.equal(TEST_DATABASE_NAME, "nivasa_test");

  for (const invalidUri of [
    "mongodb://localhost:27017/NIVASA",
    "mongodb://localhost:27017/other_database",
    "https://localhost/nivasa_test",
    "not-a-mongodb-uri",
  ]) {
    assert.throws(() => assertTestMongoUri(invalidUri), (error) => {
      assert.doesNotMatch(error.message, /test-secret|test-user/);
      return true;
    });
  }
});

test("temporary collection names use allowed prefixes, stay short, and are collision resistant", () => {
  const names = new Set(Array.from({ length: 500 }, () => makeTemporaryCollectionName("t_cloudinary_refs")));
  assert.equal(names.size, 500);

  for (const name of names) {
    assert.equal(assertTestCollectionName(name, "t_cloudinary_refs"), name);
    assert.ok(Buffer.byteLength(name, "utf8") <= MAX_TEST_COLLECTION_NAME_BYTES);
    assert.match(name, /^t_cloudinary_refs_[a-f0-9]{16}$/);
  }

  assert.throws(() => assertTestCollectionName("listings", "t_cloudinary_refs"));
  assert.throws(() => makeTemporaryCollectionName("listings"));
});

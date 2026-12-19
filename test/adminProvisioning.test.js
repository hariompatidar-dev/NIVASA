const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");
const mongoose = require("mongoose");
const User = require("../models/user.js");
const {
  TEST_DATABASE_NAME,
  MONGO_TEST_CONNECTION_OPTIONS,
  getTestMongoUri,
  registerMongoTestCleanup,
  createTemporaryCollection,
} = require("../utils/mongoTestConfig.js");

const testMongoUri = getTestMongoUri();

test("registered users default to the non-admin role", () => {
  const user = new User({ username: "ordinaryuser", email: "ordinary@example.test" });
  assert.equal(user.role, "user");
});

test("admin provisioning CLI requires an explicit existing username", () => {
  const script = path.join(__dirname, "..", "scripts", "promote-admin.js");
  const result = spawnSync(process.execPath, [script], {
    cwd: path.join(__dirname, ".."),
    encoding: "utf8",
    env: { PATH: process.env.PATH, NODE_ENV: "test" },
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: node scripts\/promote-admin\.js <existing-username>/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /mongodb(?:\+srv)?:\/\/[^\s]+/i);
});

test("test-mode admin provisioning rejects databases other than nivasa_test before connecting", () => {
  const script = path.join(__dirname, "..", "scripts", "promote-admin.js");
  const result = spawnSync(process.execPath, [script, "missing-user"], {
    cwd: path.join(__dirname, ".."),
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "test",
      MONGODB_TEST_URI: "mongodb://localhost:27017/other_database",
      NIVASA_ADMIN_TEST_USER_COLLECTION: "t_admin_users_0123456789abcdef",
      NIVASA_ADMIN_TEST_GUARD_COLLECTION: "t_admin_guard_0123456789abcdef",
    },
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /may only use the nivasa_test database/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /mongodb(?:\+srv)?:\/\/[^\s]+/i);
});

test(
  "admin provisioning CLI rejects a username that is not registered",
  {
    skip: testMongoUri ? false : "Set MONGODB_TEST_URI to run MongoDB integration tests against nivasa_test.",
    timeout: 30000,
  },
  async (t) => {
    const client = new mongoose.mongo.MongoClient(testMongoUri, MONGO_TEST_CONNECTION_OPTIONS);
    const resources = registerMongoTestCleanup(t, { client });
    try {
      await client.connect();
      const database = client.db();
      assert.equal(database.databaseName, TEST_DATABASE_NAME);
      const users = await createTemporaryCollection(database, "t_admin_users", resources);
      const guards = await createTemporaryCollection(database, "t_admin_guard", resources);
      const script = path.join(__dirname, "..", "scripts", "promote-admin.js");
      const username = `missinguser${crypto.randomBytes(8).toString("hex")}`;
      const result = spawnSync(process.execPath, [script, username], {
        cwd: path.join(__dirname, ".."),
        encoding: "utf8",
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          MONGODB_TEST_URI: testMongoUri,
          NIVASA_ADMIN_TEST_USER_COLLECTION: users.name,
          NIVASA_ADMIN_TEST_GUARD_COLLECTION: guards.name,
        },
      });

      assert.equal(result.status, 1, result.error?.message || result.stderr);
      assert.match(result.stderr, /No registered account found/);
      assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /mongodb(?:\+srv)?:\/\/[^\s]+/i);
      assert.equal(await users.collection.countDocuments({}), 0);
      assert.equal(await guards.collection.countDocuments({}), 0);
    } finally {
      await resources.cleanup();
    }
  },
);

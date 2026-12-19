const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const User = require("../models/user.js");
const AdminRoleGuard = require("../models/adminRoleGuard.js");
const { setUserRole } = require("../utils/adminRoles.js");
const {
  TEST_DATABASE_NAME,
  MONGO_TEST_CONNECTION_OPTIONS,
  getTestMongoUri,
  registerMongoTestCleanup,
  createTemporaryCollection,
} = require("../utils/mongoTestConfig.js");

const testMongoUri = getTestMongoUri();

test(
  "serialized role changes preserve one administrator under concurrent demotions",
  {
    skip: testMongoUri ? false : "Set MONGODB_TEST_URI to run MongoDB integration tests against nivasa_test.",
    timeout: 45000,
  },
  async (t) => {
    const connection = mongoose.createConnection(testMongoUri, MONGO_TEST_CONNECTION_OPTIONS);
    const resources = registerMongoTestCleanup(t, { connection });
    try {
      await connection.asPromise();
      assert.equal(connection.name, TEST_DATABASE_NAME);
      const userCollection = await createTemporaryCollection(connection.db, "t_admin_users", resources);
      const guardCollection = await createTemporaryCollection(connection.db, "t_admin_guard", resources);
      const TestUser = connection.model("NivasaAdminRoleTestUser", User.schema, userCollection.name);
      const TestAdminRoleGuard = connection.model(
        "NivasaAdminRoleTestGuard",
        AdminRoleGuard.schema,
        guardCollection.name,
      );
      const suffix = crypto.randomBytes(8).toString("hex");
      const usernames = [`nivasaadmin${suffix}a`, `nivasaadmin${suffix}b`];

      const first = await TestUser.register(
        new TestUser({ username: usernames[0], email: `${usernames[0]}@example.test`, role: "admin" }),
        "integration-test-password",
      );
      const second = await TestUser.register(
        new TestUser({ username: usernames[1], email: `${usernames[1]}@example.test`, role: "admin" }),
        "integration-test-password",
      );

      const models = { userModel: TestUser, adminRoleGuardModel: TestAdminRoleGuard };
      await setUserRole(first._id, "user", models);
      await assert.rejects(setUserRole(second._id, "user", models), /At least one administrator must remain/);
      await setUserRole(first._id, "admin", models);

      const outcomes = await Promise.allSettled([
        setUserRole(first._id, "user", models),
        setUserRole(second._id, "user", models),
      ]);
      assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
      assert.equal(await TestUser.countDocuments({ username: { $in: usernames }, role: "admin" }), 1);
    } finally {
      await resources.cleanup();
    }
  },
);

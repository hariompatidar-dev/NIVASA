if (process.env.NODE_ENV !== 'test') require('dotenv').config();

const mongoose = require('mongoose');
const User = require('../models/user.js');
const AdminRoleGuard = require('../models/adminRoleGuard.js');
const { setUserRole } = require('../utils/adminRoles.js');
const {
  MONGO_TEST_CONNECTION_OPTIONS,
  assertTestMongoUri,
  assertTestCollectionName,
} = require('../utils/mongoTestConfig.js');

function resolveDatabaseConfig() {
  if (process.env.NODE_ENV === 'test') {
    const dbUrl = process.env.MONGODB_TEST_URI;
    if (!dbUrl) throw new Error('MongoDB test URI is required in test mode.');
    assertTestMongoUri(dbUrl);
    const userCollectionName = assertTestCollectionName(
      process.env.NIVASA_ADMIN_TEST_USER_COLLECTION,
      't_admin_users',
    );
    const guardCollectionName = assertTestCollectionName(
      process.env.NIVASA_ADMIN_TEST_GUARD_COLLECTION,
      't_admin_guard',
    );
    return { dbUrl, userCollectionName, guardCollectionName, testMode: true };
  }

  if (
    process.env.NIVASA_ADMIN_TEST_USER_COLLECTION ||
    process.env.NIVASA_ADMIN_TEST_GUARD_COLLECTION
  ) {
    throw new Error('Test collection overrides are only available in test mode.');
  }
  const dbUrl = process.env.ATLASDB_URL;
  if (!dbUrl) throw new Error('Set ATLASDB_URL in the environment before running this command.');
  return { dbUrl, testMode: false };
}

async function main() {
  const username = process.argv[2]?.trim();
  if (!username || process.argv.length !== 3) {
    console.error('Usage: node scripts/promote-admin.js <existing-username>');
    process.exitCode = 1;
    return;
  }

  let configuration;
  try {
    configuration = resolveDatabaseConfig();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  let connection;
  let failed = false;
  try {
    if (configuration.testMode) {
      connection = mongoose.createConnection(configuration.dbUrl, MONGO_TEST_CONNECTION_OPTIONS);
      await connection.asPromise();
      const TestUser = connection.model(
        'NivasaAdminTestUser',
        User.schema,
        configuration.userCollectionName,
      );
      const TestAdminRoleGuard = connection.model(
        'NivasaAdminTestRoleGuard',
        AdminRoleGuard.schema,
        configuration.guardCollectionName,
      );
      const user = await TestUser.findOne({ username }).select('_id username');
      if (!user) {
        console.error(`No registered account found for username "${username}".`);
        failed = true;
      } else {
        await setUserRole(user._id, 'admin', {
          userModel: TestUser,
          adminRoleGuardModel: TestAdminRoleGuard,
        });
        console.log(`Administrator access granted to "${username}".`);
      }
    } else {
      await mongoose.connect(configuration.dbUrl);
      const user = await User.findOne({ username }).select('_id username');
      if (!user) {
        console.error(`No registered account found for username "${username}".`);
        failed = true;
      } else {
        await setUserRole(user._id, 'admin');
        console.log(`Administrator access granted to "${username}".`);
      }
    }
  } catch {
    console.error(
      'Administrator provisioning failed. Check the account and database configuration.',
    );
    failed = true;
  } finally {
    try {
      if (connection) await connection.close();
      else await mongoose.disconnect();
    } catch {
      console.error('Administrator provisioning could not close its database connection.');
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
}

main().catch(() => {
  console.error('Administrator provisioning failed. Check the account and database configuration.');
  process.exitCode = 1;
});

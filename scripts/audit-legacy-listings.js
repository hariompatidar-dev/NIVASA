if (process.env.NODE_ENV !== 'test') require('dotenv').config();

const { MongoClient } = require('mongoose').mongo;
const { runLegacyListingAudit } = require('../utils/legacyListingAudit.js');
const {
  MONGO_TEST_CONNECTION_OPTIONS,
  assertTestMongoUri,
  assertTestCollectionName,
} = require('../utils/mongoTestConfig.js');

const usage = 'Usage: node scripts/audit-legacy-listings.js (read-only; accepts no flags)';

function resolveDatabaseConfig() {
  if (process.env.NODE_ENV === 'test') {
    const dbUrl = process.env.MONGODB_TEST_URI;
    if (!dbUrl) throw new Error('MongoDB test URI is required in test mode.');
    assertTestMongoUri(dbUrl);
    const listingCollectionName = assertTestCollectionName(
      process.env.NIVASA_AUDIT_TEST_LISTING_COLLECTION,
      't_legacy_audit',
    );
    const userCollectionName = assertTestCollectionName(
      process.env.NIVASA_AUDIT_TEST_USER_COLLECTION,
      't_legacy_users',
    );
    return { dbUrl, listingCollectionName, userCollectionName, testMode: true };
  }

  if (
    process.env.NIVASA_AUDIT_TEST_LISTING_COLLECTION ||
    process.env.NIVASA_AUDIT_TEST_USER_COLLECTION
  ) {
    throw new Error('Test collection overrides are only available in test mode.');
  }
  const dbUrl = process.env.ATLASDB_URL;
  if (!dbUrl) {
    throw new Error('Set ATLASDB_URL in the environment before running this read-only command.');
  }
  return {
    dbUrl,
    listingCollectionName: 'listings',
    userCollectionName: 'users',
    testMode: false,
  };
}

async function main() {
  if (process.argv.length > 2) {
    console.error(usage);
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

  const client = new MongoClient(
    configuration.dbUrl,
    configuration.testMode ? MONGO_TEST_CONNECTION_OPTIONS : undefined,
  );
  let failed = false;
  try {
    await client.connect();
    const database = client.db();
    const audit = await runLegacyListingAudit({
      listingCollection: database.collection(configuration.listingCollectionName),
      userCollection: database.collection(configuration.userCollectionName),
    });
    console.log(
      JSON.stringify({ mode: 'read-only', targetDatabase: database.databaseName, audit }, null, 2),
    );
  } catch {
    console.error('Legacy listing audit failed. Check database configuration and availability.');
    failed = true;
  } finally {
    try {
      await client.close();
    } catch {
      console.error('Legacy listing audit could not close its database connection.');
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
}

main().catch(() => {
  console.error('Legacy listing audit failed. Check database configuration and availability.');
  process.exitCode = 1;
});

const crypto = require('node:crypto');

const TEST_DATABASE_NAME = 'nivasa_test';
const MAX_TEST_COLLECTION_NAME_BYTES = 38;
const TEST_COLLECTION_SUFFIX_PATTERN = /^[a-f0-9]{16}$/;
const TEMPORARY_COLLECTION_PREFIXES = new Set([
  't_cloudinary_refs',
  't_cloudinary_cleanup',
  't_cloudinary_replace',
  't_legacy_audit',
  't_legacy_users',
  't_admin_users',
  't_admin_guard',
  't_demo_users',
  't_demo_listings',
  't_public_listings',
  't_public_users',
]);
const MONGO_TEST_CONNECTION_OPTIONS = Object.freeze({
  serverSelectionTimeoutMS: 8000,
  connectTimeoutMS: 8000,
  socketTimeoutMS: 15000,
  maxPoolSize: 2,
});

function mongoDatabaseName(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('MongoDB test URI must be a valid MongoDB connection URL.');
  }

  if (parsed.protocol !== 'mongodb:' && parsed.protocol !== 'mongodb+srv:') {
    throw new Error('MongoDB test URI must use mongodb or mongodb+srv.');
  }
  if (!parsed.hostname) throw new Error('MongoDB test URI must include a server host.');

  let databaseName;
  try {
    const pathSegments = parsed.pathname.split('/').filter(Boolean);
    if (pathSegments.length !== 1) throw new Error('Missing or ambiguous database path.');
    databaseName = decodeURIComponent(pathSegments[0]);
  } catch {
    throw new Error('MongoDB test URI must include a valid database name.');
  }
  if (!databaseName) throw new Error('MongoDB test URI must include a database name.');
  return databaseName;
}

function assertTestMongoUri(uri) {
  if (mongoDatabaseName(uri) !== TEST_DATABASE_NAME) {
    throw new Error(`MongoDB integration tests may only use the ${TEST_DATABASE_NAME} database.`);
  }
  return uri;
}

function getTestMongoUri(environment = process.env) {
  const uri = environment.MONGODB_TEST_URI;
  if (uri === undefined || uri === '') return null;
  return assertTestMongoUri(uri);
}

function assertTestCollectionName(name, prefix) {
  if (
    typeof name !== 'string' ||
    !TEMPORARY_COLLECTION_PREFIXES.has(prefix) ||
    !name.startsWith(`${prefix}_`) ||
    !TEST_COLLECTION_SUFFIX_PATTERN.test(name.slice(prefix.length + 1)) ||
    Buffer.byteLength(name, 'utf8') > MAX_TEST_COLLECTION_NAME_BYTES
  ) {
    throw new Error('MongoDB integration tests require a generated temporary collection name.');
  }
  return name;
}

function isTemporaryTestCollectionName(name) {
  if (typeof name !== 'string') return false;
  for (const prefix of TEMPORARY_COLLECTION_PREFIXES) {
    if (
      name.startsWith(`${prefix}_`) &&
      TEST_COLLECTION_SUFFIX_PATTERN.test(name.slice(prefix.length + 1))
    ) {
      return true;
    }
  }
  return false;
}

function makeTemporaryCollectionName(prefix) {
  if (!TEMPORARY_COLLECTION_PREFIXES.has(prefix)) {
    throw new Error('MongoDB integration test collection prefix is invalid.');
  }
  return assertTestCollectionName(`${prefix}_${crypto.randomBytes(8).toString('hex')}`, prefix);
}

function withTimeout(operation, message, timeoutMs = 7000) {
  let timer;
  return Promise.race([
    Promise.resolve().then(operation),
    new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function registerMongoTestCleanup(t, { client, connection } = {}) {
  const ownedCollections = [];
  let cleanupPromise;
  const cleanup = {
    trackCollection(database, name, prefix) {
      assertTestCollectionName(name, prefix);
      ownedCollections.push({ database, name });
    },
    cleanup() {
      if (cleanupPromise) return cleanupPromise;
      cleanupPromise = (async () => {
        const failures = [];
        for (const { database, name } of ownedCollections.reverse()) {
          try {
            await withTimeout(
              () => database.dropCollection(name),
              `Timed out dropping temporary MongoDB test collection ${name}.`,
            );
          } catch (error) {
            failures.push(
              new Error(`Could not drop temporary MongoDB test collection ${name}.`, {
                cause: error,
              }),
            );
          }
        }
        try {
          if (client)
            await withTimeout(() => client.close(), 'Timed out closing the MongoDB test client.');
        } catch (error) {
          failures.push(new Error('Could not close the MongoDB test client.', { cause: error }));
        }
        try {
          if (connection) {
            await withTimeout(
              () => connection.close(true),
              'Timed out closing the Mongoose test connection.',
            );
          }
        } catch (error) {
          failures.push(
            new Error('Could not close the Mongoose test connection.', { cause: error }),
          );
        }
        if (failures.length) throw new AggregateError(failures, 'MongoDB test cleanup failed.');
      })();
      return cleanupPromise;
    },
  };

  t.after(() => cleanup.cleanup(), { timeout: 30000 });

  return cleanup;
}

async function createTemporaryCollection(database, prefix, cleanup) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const name = makeTemporaryCollectionName(prefix);
    try {
      const collection = await database.createCollection(name);
      cleanup.trackCollection(database, name, prefix);
      return { name, collection, prefix };
    } catch (error) {
      if (error?.code === 48 || error?.codeName === 'NamespaceExists') continue;
      throw new Error(`Could not create temporary MongoDB test collection ${name}.`, {
        cause: error,
      });
    }
  }
  throw new Error('Could not generate a unique temporary MongoDB test collection name.');
}

module.exports = {
  TEST_DATABASE_NAME,
  MAX_TEST_COLLECTION_NAME_BYTES,
  MONGO_TEST_CONNECTION_OPTIONS,
  TEMPORARY_COLLECTION_PREFIXES,
  mongoDatabaseName,
  assertTestMongoUri,
  getTestMongoUri,
  assertTestCollectionName,
  isTemporaryTestCollectionName,
  makeTemporaryCollectionName,
  registerMongoTestCleanup,
  createTemporaryCollection,
};

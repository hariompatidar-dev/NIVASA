const mongoose = require('mongoose');
const fs = require('node:fs');
const path = require('node:path');
const Listing = require('../models/listing');
const User = require('../models/user');
const { listingSchema } = require('../schema');
const { isNivasaProperty } = require('../utils/listingVisibility');
const {
  getTestMongoUri,
  TEST_DATABASE_NAME,
  MONGO_TEST_CONNECTION_OPTIONS,
} = require('../utils/mongoTestConfig');
const inventory = require('../data/demoProperties.json');

class InputError extends Error {}

function parseArgs(args) {
  const owners = args.filter((arg) => arg.startsWith('--owner-username='));
  const username = owners[0]?.slice('--owner-username='.length);
  if (owners.length !== 1 || !username || username.trim() !== username) {
    throw new InputError('Provide exactly one --owner-username=EXACT_USERNAME.');
  }
  const flags = args.filter((arg) => arg !== owners[0]);
  if (flags.length > 1 || flags.some((flag) => !['--apply', '--dry-run'].includes(flag))) {
    throw new InputError('Choose either --dry-run or --apply.');
  }
  return { username, apply: flags[0] === '--apply' };
}

function target(environment) {
  try {
    const uri = getTestMongoUri(environment);
    if (uri && new URL(uri).pathname === '/nivasa_test') return uri;
  } catch {
    // Never include driver or URL errors in CLI output.
  }
  throw new InputError('MONGODB_TEST_URI must target exactly nivasa_test.');
}

async function prepare(owner, Model = Listing) {
  if (inventory.length !== 40 || new Set(inventory.map((row) => row.demoSeedKey)).size !== 40) {
    throw new InputError('Expected 40 unique demo keys.');
  }
  return Promise.all(
    inventory.map(async (row) => {
      const {
        region,
        demoSeedKey,
        isDemo,
        locationApproximate,
        images,
        approvalStatus,
        ...fields
      } = row;
      if (
        isDemo !== true ||
        !locationApproximate ||
        !demoSeedKey ||
        approvalStatus !== 'approved' ||
        !Number.isFinite(fields.latitude) ||
        !Number.isFinite(fields.longitude) ||
        !images.length ||
        images.some(
          (image) =>
            image.filename ||
            !/^\/images\/demo-properties\/\d+\.jpg$/.test(image.url) ||
            !fs.existsSync(path.join(__dirname, '../public', image.url)),
        )
      ) {
        throw new InputError('Invalid demo metadata or missing image.');
      }
      const { value, error } = listingSchema.validate({ listing: fields });
      if (error) throw new InputError('Demo property failed form validation.');
      const listing = new Model({
        ...value.listing,
        owner,
        demoSeedKey,
        isDemo: true,
        locationApproximate: true,
        approvalStatus,
        images,
        image: images[0],
      });
      await listing.validate();
      if (!isNivasaProperty(listing, { ownerExists: true }))
        throw new InputError('Invalid demo property.');
      return listing;
    }),
  );
}

async function seed({ UserModel, ListingModel }, { username, apply = false }) {
  if (ListingModel.db.name !== TEST_DATABASE_NAME || UserModel.db !== ListingModel.db) {
    throw new InputError('Refusing an unexpected database.');
  }
  const owner = await UserModel.collection.findOne(
    { username, role: 'user' },
    { projection: { _id: 1 }, collation: { locale: 'simple' } },
  );
  if (!owner) throw new InputError('An existing non-admin owner is required.');
  const documents = await prepare(owner._id, ListingModel);
  const collection = ListingModel.collection;
  const existing = await collection
    .find(
      { demoSeedKey: { $in: documents.map((doc) => doc.demoSeedKey) } },
      { projection: { demoSeedKey: 1, owner: 1, isDemo: 1 } },
    )
    .toArray();
  if (new Set(existing.map((row) => row.demoSeedKey)).size !== existing.length) {
    throw new InputError('Duplicate demo keys already exist.');
  }
  const matches = (row) => row?.isDemo === true && owner._id.equals(row.owner);
  if (!existing.every(matches)) throw new InputError('Demo key conflict or different owner.');
  const keys = new Set(existing.map((row) => row.demoSeedKey));
  const toInsert = documents.filter((doc) => !keys.has(doc.demoSeedKey));
  const summary = {
    mode: apply === true ? 'apply' : 'dry-run',
    valid: documents.length,
    inserted: 0,
    skippedExisting: existing.length,
  };
  if (apply !== true) {
    return {
      ...summary,
      wouldInsert: toInsert.length,
      wouldInsertApproved: toInsert.filter((doc) => doc.approvalStatus === 'approved').length,
    };
  }

  await collection.createIndex(
    { demoSeedKey: 1 },
    { unique: true, partialFilterExpression: { demoSeedKey: { $type: 'string' } } },
  );
  for (const doc of toInsert) {
    try {
      await doc.save();
      summary.inserted++;
    } catch (error) {
      if (
        error.code !== 11000 ||
        !matches(await collection.findOne({ demoSeedKey: doc.demoSeedKey }))
      )
        throw error;
      summary.skippedExisting++;
    }
  }
  return summary;
}

async function main(args) {
  const options = parseArgs(args);
  const uri = target(process.env);
  const db = mongoose.createConnection();
  try {
    await db.openUri(uri, {
      ...MONGO_TEST_CONNECTION_OPTIONS,
      dbName: TEST_DATABASE_NAME,
      autoCreate: false,
      autoIndex: false,
    });
    const UserModel = db.model('User', User.schema, User.collection.name);
    const ListingModel = db.model('Listing', Listing.schema, Listing.collection.name);
    console.log(await seed({ UserModel, ListingModel }, options));
  } finally {
    await db.close();
  }
}

if (require.main === module)
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof InputError
        ? error.message
        : 'Demo import stopped. Preview again before retrying.',
    );
    process.exitCode = 1;
  });

module.exports = { parseArgs, target, prepare, seed };

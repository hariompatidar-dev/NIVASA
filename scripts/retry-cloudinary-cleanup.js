require('dotenv').config();

const mongoose = require('mongoose');
const { cloudinary } = require('../cloudConfig.js');
const { retryPendingCloudinaryCleanup } = require('../utils/cloudinaryAssets.js');

async function main() {
  if (process.argv.length > 2) {
    console.error(
      'Usage: node scripts/retry-cloudinary-cleanup.js (retries pending cleanup records)',
    );
    process.exitCode = 1;
    return;
  }

  const dbUrl = process.env.ATLASDB_URL;
  if (!dbUrl) {
    console.error('Set ATLASDB_URL in the environment before running this command.');
    process.exitCode = 1;
    return;
  }
  if (!cloudinary.config().cloud_name) {
    console.error('Cloudinary account configuration is missing; no cleanup tasks were retried.');
    process.exitCode = 1;
    return;
  }

  try {
    await mongoose.connect(dbUrl);
    const summary = await retryPendingCloudinaryCleanup();
    console.log(JSON.stringify({ targetDatabase: mongoose.connection.name, ...summary }, null, 2));
    if (summary.failed || summary.ledgerFailures) process.exitCode = 2;
  } catch {
    console.error('Cloudinary cleanup retry failed. Check database and Cloudinary availability.');
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect().catch(() => {});
  }
}

main().catch(() => {
  console.error('Cloudinary cleanup retry failed. Check database and Cloudinary availability.');
  process.exitCode = 1;
});

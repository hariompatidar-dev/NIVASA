const Listing = require("../models/listing.js");
const CloudinaryCleanup = require("../models/cloudinaryCleanup.js");
const { cloudinary } = require("../cloudConfig.js");
const { markPropertyUploadError, propertyUploadCategory } = require("./propertyUploadErrors.js");

const AMBIGUOUS_UPLOAD_RETRY_BASE_MS = 5 * 60 * 1000;
const AMBIGUOUS_UPLOAD_RETRY_MAX_MS = 6 * 60 * 60 * 1000;

function ambiguousRetryDelay(notFoundCount, baseDelay = AMBIGUOUS_UPLOAD_RETRY_BASE_MS) {
  const exponent = Math.min(Math.max(Number(notFoundCount) || 0, 0), 8);
  return Math.min(baseDelay * (2 ** exponent), AMBIGUOUS_UPLOAD_RETRY_MAX_MS);
}

function escapeRegex(value) {
  const specialCharacters = new Set([".", "*", "+", "?", "^", "$", "{", "}", "(", ")", "|", "[", "]", String.fromCharCode(92)]);
  const slash = String.fromCharCode(92);
  return [...value].map((character) => (specialCharacters.has(character) ? `${slash}${character}` : character)).join("");
}

function imageEntries(source) {
  if (!source) return [];
  if (Array.isArray(source)) return source;
  if (typeof source !== "object") return [];
  if (Array.isArray(source.images) || "image" in source) {
    return [...(Array.isArray(source.images) ? source.images : []), source.image];
  }
  return [source];
}

function isConfiguredCloudinaryUrl(value, cloudName) {
  if (typeof value !== "string" || !cloudName) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (url.hostname === `${cloudName}.res.cloudinary.com`) return true;
    const [urlCloudName] = url.pathname.split("/").filter(Boolean);
    return url.hostname === "res.cloudinary.com" && urlCloudName === cloudName;
  } catch {
    return false;
  }
}

function cloudinaryUrlPatterns(cloudName) {
  const safeCloudName = escapeRegex(cloudName);
  return [
    new RegExp(`^https://res\\.cloudinary\\.com/${safeCloudName}/`),
    new RegExp(`^https://${safeCloudName}\\.res\\.cloudinary\\.com/`),
  ];
}

function collectCloudinaryPublicIds(cloudName, ...sources) {
  const ids = new Set();
  let missingIds = 0;
  let ignoredNonCloudinary = 0;

  for (const source of sources) {
    for (const image of imageEntries(source)) {
      if (!image) continue;
      const filename = typeof image.filename === "string" ? image.filename.trim() : "";
      const url = image.url || image.path || image.secure_url;
      const cloudinaryUrl = isConfiguredCloudinaryUrl(url, cloudName);
      const publicId = cloudinaryUrl ? filename : "";

      if (publicId) ids.add(publicId);
      else if (cloudinaryUrl || (!filename && !url)) missingIds += 1;
      else ignoredNonCloudinary += 1;
    }
  }

  return { publicIds: [...ids], missingIds, ignoredNonCloudinary };
}

function getCloudinaryPublicIds(...sources) {
  return collectCloudinaryPublicIds(cloudinary.config?.().cloud_name, ...sources);
}

function createCloudinaryAssetManager({
  listingCollection = Listing.collection,
  cleanupCollection = CloudinaryCleanup.collection,
  cloudinaryClient = cloudinary,
  cloudName = cloudinaryClient.config?.().cloud_name,
  logger = console.error,
  now = () => new Date(),
  ambiguousRetryBaseMs = AMBIGUOUS_UPLOAD_RETRY_BASE_MS,
} = {}) {
  function log(message, details) {
    try {
      logger(message, details);
    } catch {
      // Logging must not interrupt cleanup.
    }
  }

  async function saveRetryRecord(publicId, failureCode, summary, {
    ambiguousUpload = false,
    notFound = false,
    notFoundCount = 0,
  } = {}) {
    const attemptedAt = now();
    const update = {
      $setOnInsert: { createdAt: attemptedAt },
      $inc: { attempts: 1 },
      $set: { lastFailure: failureCode, lastAttemptAt: attemptedAt },
    };
    if (ambiguousUpload) {
      update.$set.ambiguousUpload = true;
      update.$set.nextAttemptAt = new Date(
        attemptedAt.getTime() + ambiguousRetryDelay(notFoundCount + (notFound ? 1 : 0), ambiguousRetryBaseMs),
      );
      if (notFound) update.$inc.notFoundCount = 1;
    }

    try {
      await cleanupCollection.updateOne({ _id: publicId }, update, { upsert: true });
      summary.queued += 1;
      return true;
    } catch (error) {
      // Concurrent upserts can race on the _id uniqueness constraint. If another
      // request created the record first, update that record instead.
      if (error?.code === 11000) {
        try {
          await cleanupCollection.updateOne({ _id: publicId }, update);
          summary.queued += 1;
          return true;
        } catch {
          // Report the public ID below so an operator can recover it manually.
        }
      }
      summary.ledgerFailures += 1;
      log(`Cloudinary cleanup ledger could not save asset ${publicId}. Record this public ID for manual recovery.`);
      return false;
    }
  }

  async function queueAmbiguousUploadCleanup(publicId) {
    const summary = { queued: 0, ledgerFailures: 0 };
    const queuedAt = now();
    const update = {
      $setOnInsert: {
        createdAt: queuedAt,
        attempts: 0,
        notFoundCount: 0,
      },
      $set: {
        lastFailure: "ambiguous-upload-outcome",
        lastAttemptAt: queuedAt,
        ambiguousUpload: true,
        nextAttemptAt: new Date(queuedAt.getTime() + ambiguousRetryDelay(0, ambiguousRetryBaseMs)),
      },
    };

    try {
      await cleanupCollection.updateOne({ _id: publicId }, update, { upsert: true });
      summary.queued = 1;
    } catch (error) {
      if (error?.code === 11000) {
        try {
          await cleanupCollection.updateOne({ _id: publicId }, update);
          summary.queued = 1;
        } catch {
          summary.ledgerFailures = 1;
        }
      } else {
        summary.ledgerFailures = 1;
      }
    }

    if (summary.ledgerFailures) {
      log(`Cloudinary cleanup ledger could not save ambiguous upload ${publicId}. Record this public ID for manual recovery.`);
    }
    return summary;
  }

  async function findReference(publicId) {
    const urlPatterns = cloudinaryUrlPatterns(cloudName);
    return listingCollection.findOne(
      {
        $or: [
          {
            images: {
              $elemMatch: {
                filename: publicId,
                url: { $in: urlPatterns },
              },
            },
          },
          {
            "image.filename": publicId,
            "image.url": { $in: urlPatterns },
          },
        ],
      },
      { projection: { _id: 1 } },
    );
  }

  async function removeRetryRecord(publicId, summary, retryOptions) {
    try {
      await cleanupCollection.deleteOne({ _id: publicId });
    } catch {
      summary.failed += 1;
      summary.ledgerFailures += 1;
      await saveRetryRecord(publicId, "cleanup-ledger-remove-failed", summary, retryOptions);
    }
  }

  async function attemptDelete(publicId, summary, {
    retry = false,
    ambiguousUpload = false,
    notFoundCount = 0,
  } = {}) {
    let reference;
    try {
      reference = await findReference(publicId);
    } catch {
      summary.failed += 1;
      summary.referenceCheckFailures += 1;
      await saveRetryRecord(publicId, "listing-reference-check-failed", summary, {
        ambiguousUpload,
        notFoundCount,
      });
      return;
    }

    if (reference) {
      summary.shared += 1;
      return;
    }

    try {
      const result = await cloudinaryClient.uploader.destroy(publicId, { invalidate: true });
      if (result?.result === "ok") summary.deleted += 1;
      else if (result?.result === "not found") {
        summary.alreadyMissing += 1;
        if (retry && ambiguousUpload) {
          await saveRetryRecord(publicId, "ambiguous-upload-not-found", summary, {
            ambiguousUpload: true,
            notFound: true,
            notFoundCount,
          });
          return;
        }
      }
      else {
        summary.failed += 1;
        summary.deletionFailures += 1;
        await saveRetryRecord(publicId, "cloudinary-delete-failed", summary, {
          ambiguousUpload,
          notFoundCount,
        });
        return;
      }

      if (retry) await removeRetryRecord(publicId, summary, { ambiguousUpload, notFoundCount });
    } catch {
      summary.failed += 1;
      summary.deletionFailures += 1;
      await saveRetryRecord(publicId, "cloudinary-delete-failed", summary, {
        ambiguousUpload,
        notFoundCount,
      });
    }
  }

  async function cleanupAssets(...sources) {
    const { publicIds, missingIds, ignoredNonCloudinary } = collectCloudinaryPublicIds(cloudName, ...sources);
    const summary = {
      requested: publicIds.length,
      deleted: 0,
      alreadyMissing: 0,
      shared: 0,
      missingIds,
      ignoredNonCloudinary,
      failed: 0,
      queued: 0,
      ledgerFailures: 0,
      referenceCheckFailures: 0,
      deletionFailures: 0,
    };

    await Promise.all(publicIds.map((publicId) => attemptDelete(publicId, summary)));

    if (summary.failed) {
      log("Cloudinary image cleanup encountered failures.", {
        failed: summary.failed,
        queued: summary.queued,
        ledgerFailures: summary.ledgerFailures,
        referenceCheckFailures: summary.referenceCheckFailures,
        deletionFailures: summary.deletionFailures,
      });
    }
    if (summary.missingIds) {
      log("Cloudinary image cleanup skipped images without public IDs.", {
        missingIds: summary.missingIds,
      });
    }

    return summary;
  }

  async function retryPendingAssets({ limit = 100 } = {}) {
    const currentTime = now();
    const tasks = await cleanupCollection.find({
      $or: [
        { nextAttemptAt: { $exists: false } },
        { nextAttemptAt: { $lte: currentTime } },
      ],
    }).sort({ createdAt: 1 }).limit(limit).toArray();
    const summary = {
      attempted: 0,
      deleted: 0,
      alreadyMissing: 0,
      shared: 0,
      failed: 0,
      queued: 0,
      ledgerFailures: 0,
      referenceCheckFailures: 0,
      deletionFailures: 0,
    };

    for (const task of tasks) {
      summary.attempted += 1;
      await attemptDelete(task._id, summary, {
        retry: true,
        ambiguousUpload: Boolean(task.ambiguousUpload),
        notFoundCount: task.notFoundCount || 0,
      });
    }
    return summary;
  }

  return {
    cleanupAssets,
    cleanupListingImages: (listing) => cleanupAssets(listing),
    cleanupUploadedFiles: (files) => cleanupAssets(files),
    queueAmbiguousUploadCleanup,
    retryPendingAssets,
  };
}

const defaultManager = createCloudinaryAssetManager();

function createManagedCloudinaryStorage(storage, manager = defaultManager) {
  return {
    _handleFile(req, file, callback) {
      return storage._handleFile(req, file, (error, info) => {
        const publicId = info?.public_id || info?.filename;
        if (error && info?.uploadAttempted && publicId) {
          Promise.resolve()
            .then(() => manager.queueAmbiguousUploadCleanup(publicId))
            .catch(() => undefined)
            .then(() => callback(error));
          return;
        }
        if (!error || !info?.filename || !info?.path) return callback(error, info);
        manager.cleanupUploadedFiles([info]).then(
          () => callback(error),
          () => callback(error),
        );
      });
    },
    _removeFile(req, file, callback) {
      manager.cleanupUploadedFiles([file]).then(
        () => callback(null),
        () => callback(null),
      );
    },
  };
}

function markPropertyUploadsComplete(req, res, next) {
  req.propertyUploadsComplete = true;
  next();
}

function createCleanupUploadedAssetsOnError(manager = defaultManager) {
  return function cleanupUploadedAssetsOnError(error, req, res, next) {
    if (!req.propertyUploadsComplete || !Array.isArray(req.files) || req.files.length === 0) {
      return next(error);
    }

    if (!propertyUploadCategory(error)) {
      markPropertyUploadError(error, "post-upload-validation-or-persistence");
    }

    manager.cleanupUploadedFiles(req.files).then(
      () => next(error),
      () => next(error),
    );
  };
}

const cleanupUploadedAssetsOnError = createCleanupUploadedAssetsOnError();

async function deleteListingAndCleanupImages(listingId, listingSnapshot) {
  let deletedListing;
  try {
    deletedListing = await Listing.findByIdAndDelete(listingId);
  } catch (error) {
    try {
      const recordStillExists = await Listing.exists({ _id: listingId });
      if (!recordStillExists && listingSnapshot) {
        await defaultManager.cleanupListingImages(listingSnapshot);
      }
    } catch {
      // If record state cannot be verified, leave its assets untouched.
    }
    throw error;
  }

  if (!deletedListing) return null;
  return {
    listing: deletedListing,
    cleanup: await defaultManager.cleanupListingImages(deletedListing),
  };
}

function flashCloudinaryCleanupWarning(req, summary) {
  if (summary.queued) {
    req.flash("error", `${summary.queued} image cleanup task(s) were saved for manual retry.`);
  }
  if (summary.ledgerFailures) {
    req.flash("error", `${summary.ledgerFailures} image cleanup task(s) could not be recorded; check the server log for public IDs.`);
  }
  if (summary.missingIds) {
    req.flash("error", `${summary.missingIds} image asset(s) had no public ID and were skipped.`);
  }
}

module.exports = {
  getCloudinaryPublicIds,
  createCloudinaryAssetManager,
  createManagedCloudinaryStorage,
  cleanupCloudinaryAssets: defaultManager.cleanupAssets,
  cleanupListingImages: defaultManager.cleanupListingImages,
  cleanupUploadedFiles: defaultManager.cleanupUploadedFiles,
  retryPendingCloudinaryCleanup: defaultManager.retryPendingAssets,
  markPropertyUploadsComplete,
  createCleanupUploadedAssetsOnError,
  cleanupUploadedAssetsOnError,
  deleteListingAndCleanupImages,
  flashCloudinaryCleanupWarning,
};

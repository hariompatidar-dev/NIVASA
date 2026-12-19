const { randomUUID } = require("node:crypto");
const {
  markPropertyUploadError,
  cloudinaryConfigurationPresence,
} = require("./propertyUploadErrors.js");

function resolveUploadOptions(params, req, file) {
  return Promise.resolve()
    .then(() => typeof params === "function" ? params(req, file) : params)
    .then(async (options) => {
      if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("Cloudinary upload parameters must be an object.");
      }

      const resolved = {};
      for (const [key, value] of Object.entries(options)) {
        resolved[key] = typeof value === "function" ? await value(req, file) : value;
      }
      return resolved;
    });
}

function toMulterFileInfo(result, fallbackPublicId) {
  if (!result || typeof result !== "object") return undefined;

  const publicId = typeof result.public_id === "string" && result.public_id
    ? result.public_id
    : fallbackPublicId;
  const info = {
    path: result.secure_url,
    secure_url: result.secure_url,
    filename: publicId,
    public_id: publicId,
    size: result.bytes,
    bytes: result.bytes,
  };

  for (const key of ["format", "width", "height", "resource_type", "created_at", "etag", "folder", "original_filename"]) {
    if (result[key] !== undefined) info[key] = result[key];
  }

  return info;
}

function publicIdForUpload(folder, randomId) {
  const normalizedFolder = typeof folder === "string" ? folder.replace(/^\/+|\/+$/g, "") : "";
  return normalizedFolder ? `${normalizedFolder}/${randomId}` : randomId;
}

function requestAlreadyAborted(req) {
  return Boolean(req?.aborted || (req?.destroyed && req.complete !== true && !req.readableEnded));
}

function createCloudinaryMulterStorage({ cloudinary, params = {}, idGenerator = randomUUID } = {}) {
  if (typeof cloudinary?.uploader?.upload_stream !== "function") {
    throw new TypeError("A Cloudinary client with uploader.upload_stream is required.");
  }

  return {
    _handleFile(req, file, callback) {
      let randomId;
      try {
        randomId = idGenerator();
        if (typeof randomId !== "string" || !/^[A-Za-z0-9_-]+$/.test(randomId)) {
          throw new TypeError("The Cloudinary public ID generator returned an invalid identifier.");
        }
      } catch (error) {
        callback(markPropertyUploadError(error, "upload-configuration"));
        return;
      }

      let publicId = randomId;
      let uploadStream;
      let uploadAttempted = false;
      let settled = false;
      let uploadOptions;

      const removeLifecycleListeners = () => {
        req?.removeListener?.("aborted", onRequestAborted);
        req?.removeListener?.("close", onRequestClose);
        file.stream.removeListener("error", onFileError);
        file.stream.removeListener("close", onFileClose);
        uploadStream?.removeListener?.("error", onUploadError);
        uploadStream?.removeListener?.("close", onUploadClose);
      };

      const destroyUploadStream = () => {
        if (!uploadStream || uploadStream.destroyed || typeof uploadStream.destroy !== "function") return;
        try {
          uploadStream.destroy();
        } catch {
          // Cleanup must not replace the original upload error.
        }
      };

      const errorInfo = (result) => {
        const info = toMulterFileInfo(result, publicId) || {};
        const actualPublicId = info.public_id || publicId;
        return {
          ...info,
          filename: actualPublicId,
          public_id: actualPublicId,
          uploadAttempted,
        };
      };

      const finish = (error, result, category = "cloudinary-provider") => {
        if (settled) return false;
        settled = true;

        let info = toMulterFileInfo(result, publicId);
        if (!error && (!info?.path || !info.filename || !Number.isFinite(info.size))) {
          error = new Error("Cloudinary upload returned incomplete file metadata.");
        }

        if (error) {
          markPropertyUploadError(error, category, {
            uploadMode: uploadAttempted ? (uploadOptions?.unsigned ? "unsigned" : "signed") : "not-started",
            configurationPresence: cloudinaryConfigurationPresence(cloudinary),
          });
          info = errorInfo(result);
          if (uploadStream) {
            file.stream.unpipe(uploadStream);
            destroyUploadStream();
          }
          if (!file.stream.destroyed && !file.stream.readableEnded) file.stream.resume();
        }

        removeLifecycleListeners();
        callback(error || null, info);
        return true;
      };

      const onRequestAborted = () => {
        if (!file.stream.destroyed) file.stream.destroy();
        finish(new Error("Request aborted during Cloudinary upload."), undefined, "upload-request-aborted");
      };
      const onRequestClose = () => {
        if (req?.aborted || (req?.complete !== true && !req?.readableEnded)) {
          onRequestAborted();
        }
      };
      const onFileError = (error) => finish(error, undefined, "upload-stream");
      const onFileClose = () => {
        if (!file.stream.readableEnded && !settled) {
          finish(new Error("Incoming file stream closed before upload completed."), undefined, "upload-stream");
        }
      };
      const onUploadError = (error) => finish(error);
      const onUploadClose = () => {
        if (!settled && !uploadStream?.writableFinished) {
          finish(new Error("Cloudinary upload stream closed before upload completed."), undefined, "cloudinary-provider");
        }
      };

      // Attach listeners before resolving options; the request can be aborted while
      // an asynchronous option function is still running.
      req?.once?.("aborted", onRequestAborted);
      req?.once?.("close", onRequestClose);
      file.stream.once("error", onFileError);
      file.stream.once("close", onFileClose);

      if (requestAlreadyAborted(req)) {
        finish(new Error("Request was already aborted before the Cloudinary upload started."), undefined, "upload-request-aborted");
        return;
      }

      resolveUploadOptions(params, req, file)
        .then((options) => {
          if (settled) return;

          uploadOptions = options;
          publicId = publicIdForUpload(options.folder, randomId);
          // Always use the server-generated value, even if a params callback
          // returned a public_id of its own.
          options.public_id = publicId;
          uploadAttempted = true;
          uploadStream = cloudinary.uploader.upload_stream(options, (error, result) => finish(error, result));

          if (settled) {
            destroyUploadStream();
            return;
          }
          if (!uploadStream || typeof uploadStream.write !== "function" || typeof uploadStream.once !== "function") {
            finish(new TypeError("Cloudinary upload_stream did not return a writable stream."), undefined, "upload-configuration");
            return;
          }

          uploadStream.once("error", onUploadError);
          uploadStream.once("close", onUploadClose);
          file.stream.pipe(uploadStream);
        })
        .catch((error) => finish(error, undefined, "upload-configuration"));
    },

    _removeFile(req, file, callback) {
      if (!file.filename) return callback(null);
      try {
        cloudinary.uploader.destroy(file.filename, { invalidate: true }, callback);
      } catch (error) {
        callback(error);
      }
    },
  };
}

module.exports = { createCloudinaryMulterStorage, toMulterFileInfo, publicIdForUpload };

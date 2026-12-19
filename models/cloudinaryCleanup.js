const mongoose = require("mongoose");

const cloudinaryCleanupSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    createdAt: { type: Date, required: true },
    attempts: { type: Number, required: true, min: 0, default: 0 },
    lastFailure: { type: String, required: true },
    lastAttemptAt: { type: Date, required: true },
  },
  {
    autoCreate: false,
    autoIndex: false,
    versionKey: false,
  },
);

module.exports = mongoose.model("CloudinaryCleanup", cloudinaryCleanupSchema);

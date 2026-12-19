const mongoose = require("mongoose");

const favouriteSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    property: { type: mongoose.Schema.Types.ObjectId, ref: "Listing", required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

favouriteSchema.index({ user: 1, property: 1 }, { unique: true });
favouriteSchema.index({ user: 1, createdAt: -1 });

module.exports = mongoose.model("Favourite", favouriteSchema);

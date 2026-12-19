const Favourite = require("../models/favourite.js");

async function getFavouriteIds(userId) {
  if (!userId) return [];
  return Favourite.find({ user: userId }).distinct("property");
}

module.exports = { getFavouriteIds };

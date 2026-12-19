const PLACEHOLDER_IMAGE = "/images/property-placeholder.svg";

function getListingImages(listing) {
  const images = Array.isArray(listing?.images)
    ? listing.images.filter((image) => image?.url)
    : [];
  if (images.length) return images;
  return listing?.image?.url ? [listing.image] : [];
}

function getPrimaryImage(listing) {
  return getListingImages(listing)[0]?.url || PLACEHOLDER_IMAGE;
}

module.exports = { PLACEHOLDER_IMAGE, getListingImages, getPrimaryImage };

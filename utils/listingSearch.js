const { currencies } = require('./currency');
const ExpressError = require('./ExpressError');
const MAX_PRICE = 100000000000;
const MAX_AREA = 100000000;
const PAGE_SIZE = 12;
const PROPERTY_TYPES = new Set([
  'Apartment',
  'Independent House',
  'Villa',
  'Plot / Land',
  'Commercial Property',
]);
const FURNISHING_STATUSES = new Set(['Furnished', 'Semi-furnished', 'Unfurnished']);

const getText = (value, maxLength = 100) =>
  typeof value === 'string' ? value.trim().slice(0, maxLength) : '';

const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

const getNumber = (value, { minimum = 0, maximum, integer = false, multiple } = {}) => {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (typeof value === 'string') {
    value = value.trim();
    if (!value || !NUMBER_PATTERN.test(value)) return undefined;
  }
  const parsed = Number(value);
  if (
    !Number.isFinite(parsed) ||
    parsed < minimum ||
    parsed > maximum ||
    (integer && !Number.isInteger(parsed)) ||
    (multiple && !Number.isInteger(parsed / multiple))
  ) {
    return undefined;
  }
  return parsed;
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function normalizeFilters(query = {}, fixedType) {
  const filters = {
    q: getText(query.q, 100),
    location: getText(query.location, 100),
    listingType:
      fixedType ||
      (query.listingType === 'sale' || query.listingType === 'rent' ? query.listingType : ''),
    propertyType: PROPERTY_TYPES.has(query.propertyType) ? query.propertyType : '',
    minPrice: getNumber(query.minPrice, { minimum: 1, maximum: MAX_PRICE }),
    maxPrice: getNumber(query.maxPrice, { minimum: 1, maximum: MAX_PRICE }),
    bedrooms: getNumber(query.bedrooms, { maximum: 100, integer: true }),
    bathrooms: getNumber(query.bathrooms, { maximum: 100, multiple: 0.5 }),
    furnishingStatus: FURNISHING_STATUSES.has(query.furnishingStatus) ? query.furnishingStatus : '',
    minArea: getNumber(query.minArea, { minimum: 1, maximum: MAX_AREA, integer: true }),
    maxArea: getNumber(query.maxArea, { minimum: 1, maximum: MAX_AREA, integer: true }),
    sort: ['newest', 'price_asc', 'price_desc'].includes(query.sort) ? query.sort : 'newest',
    page: Math.max(
      1,
      Math.min(100000, Math.floor(getNumber(query.page, { minimum: 1, maximum: 100000 }) || 1)),
    ),
  };

  if (
    filters.minPrice !== undefined &&
    filters.maxPrice !== undefined &&
    filters.minPrice > filters.maxPrice
  ) {
    [filters.minPrice, filters.maxPrice] = [filters.maxPrice, filters.minPrice];
  }
  if (
    filters.minArea !== undefined &&
    filters.maxArea !== undefined &&
    filters.minArea > filters.maxArea
  ) {
    [filters.minArea, filters.maxArea] = [filters.maxArea, filters.minArea];
  }
  const byPrice =
    filters.minPrice !== undefined ||
    filters.maxPrice !== undefined ||
    filters.sort.startsWith('price_');
  // Older links omit currency entirely and were always denominated in rupees.
  filters.currency = query.currency === undefined && byPrice ? 'INR' : (query.currency ?? '');
  if ((filters.currency !== '' || byPrice) && !currencies.includes(filters.currency)) {
    throw new ExpressError(400, 'Select a currency to filter or sort by price.');
  }
  if (filters.minArea !== undefined || filters.maxArea !== undefined) {
    filters.areaUnit = query.areaUnit === 'sqm' ? 'sqm' : 'sqft';
  }
  return filters;
}

function buildListingFilter(filters) {
  const clauses = [];
  if (filters.currency) {
    clauses.push(
      filters.currency === 'INR'
        ? { $or: [{ currency: 'INR' }, { currency: { $exists: false } }] }
        : { currency: filters.currency },
    );
  }
  if (filters.areaUnit) {
    clauses.push(
      filters.areaUnit === 'sqft'
        ? { $or: [{ areaUnit: 'sqft' }, { areaUnit: { $exists: false } }] }
        : { areaUnit: 'sqm' },
    );
  }
  if (filters.listingType) clauses.push({ listingType: filters.listingType });
  if (filters.propertyType) clauses.push({ propertyType: filters.propertyType });
  if (filters.furnishingStatus) clauses.push({ furnishingStatus: filters.furnishingStatus });
  if (filters.q) {
    const term = new RegExp(escapeRegex(filters.q), 'i');
    clauses.push({ $or: [{ title: term }, { location: term }, { city: term }] });
  }
  if (filters.location) {
    const location = new RegExp(escapeRegex(filters.location), 'i');
    clauses.push({
      $or: [{ city: location }, { location }, { state: location }, { country: location }],
    });
  }
  const ranges = [
    ['price', filters.minPrice, filters.maxPrice],
    ['bedrooms', filters.bedrooms, undefined],
    ['bathrooms', filters.bathrooms, undefined],
    ['areaSqFt', filters.minArea, filters.maxArea],
  ];
  for (const [field, minimum, maximum] of ranges) {
    if (minimum === undefined && maximum === undefined) continue;
    const range = {};
    if (minimum !== undefined) range.$gte = minimum;
    if (maximum !== undefined) range.$lte = maximum;
    clauses.push({ [field]: range });
  }
  return clauses.length ? { $and: clauses } : {};
}

function sortFor(sort) {
  if (sort === 'price_asc') return { price: 1, createdAt: -1 };
  if (sort === 'price_desc') return { price: -1, createdAt: -1 };
  return { createdAt: -1, _id: -1 };
}

function pageUrl(filters, page) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (key === 'page' || value === '' || value === undefined) continue;
    params.set(key, String(value));
  }
  if (page > 1) params.set('page', String(page));
  const query = params.toString();
  return query ? `/listings?${query}` : '/listings';
}

module.exports = { PAGE_SIZE, normalizeFilters, buildListingFilter, sortFor, pageUrl, escapeRegex };

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeFilters,
  buildListingFilter,
  sortFor,
  pageUrl,
  escapeRegex,
} = require('../utils/listingSearch.js');

test('normalizes filters and constrains supported values', () => {
  const filters = normalizeFilters({
    listingType: 'rent',
    propertyType: 'Villa',
    bedrooms: '3',
    minPrice: '120000',
    maxPrice: '60000',
    furnishingStatus: 'not-a-real-option',
    page: '2.9',
  });

  assert.equal(filters.listingType, 'rent');
  assert.equal(filters.propertyType, 'Villa');
  assert.equal(filters.bedrooms, 3);
  assert.equal(filters.minPrice, 60000);
  assert.equal(filters.maxPrice, 120000);
  assert.equal(filters.furnishingStatus, '');
  assert.equal(filters.page, 2);
});

test('combines search, location, type and numeric filters in Mongo clauses', () => {
  const filters = normalizeFilters({
    q: 'maple home',
    location: 'Pune',
    listingType: 'sale',
    propertyType: 'Apartment',
    minPrice: '5000000',
    maxPrice: '10000000',
    bedrooms: '2',
    bathrooms: '2',
    minArea: '900',
    maxArea: '1600',
  });
  const clauses = buildListingFilter(filters).$and;

  assert.ok(clauses.some((clause) => clause.listingType === 'sale'));
  assert.ok(clauses.some((clause) => clause.propertyType === 'Apartment'));
  assert.ok(
    clauses.some((clause) => clause.price?.$gte === 5000000 && clause.price?.$lte === 10000000),
  );
  assert.ok(clauses.some((clause) => clause.bedrooms?.$gte === 2));
  assert.ok(clauses.some((clause) => clause.bathrooms?.$gte === 2));
  assert.ok(
    clauses.some((clause) => clause.areaSqFt?.$gte === 900 && clause.areaSqFt?.$lte === 1600),
  );
  assert.ok(clauses.some((clause) => clause.$or?.some((term) => term.title)));
  assert.ok(clauses.some((clause) => clause.$or?.some((term) => term.state)));
});

test('escapes user search text so it stays literal', () => {
  const text = 'Home (east) + loft [A]';
  const expression = new RegExp(escapeRegex(text), 'i');

  assert.equal(expression.test('Beautiful Home (east) + loft [A]'), true);
  assert.equal(expression.test('Home east loft A'), false);
});

test('uses only the allowed sort choices', () => {
  assert.deepEqual(sortFor('newest'), { createdAt: -1, _id: -1 });
  assert.deepEqual(sortFor('price_asc'), { price: 1, createdAt: -1 });
  assert.deepEqual(sortFor('price_desc'), { price: -1, createdAt: -1 });
  assert.deepEqual(sortFor('$where'), { createdAt: -1, _id: -1 });
});

test('pagination URLs preserve every active filter', () => {
  const filters = normalizeFilters({
    listingType: 'rent',
    location: 'Bengaluru North',
    propertyType: 'Apartment',
    minPrice: '30000',
    sort: 'price_asc',
    page: '2',
  });
  const url = pageUrl(filters, 3);

  assert.match(url, /^\/listings\?/);
  assert.match(url, /listingType=rent/);
  assert.match(url, /location=Bengaluru\+North/);
  assert.match(url, /propertyType=Apartment/);
  assert.match(url, /minPrice=30000/);
  assert.match(url, /sort=price_asc/);
  assert.match(url, /page=3/);
});

test('an empty search form does not create numeric filters', () => {
  const filters = normalizeFilters({
    q: '',
    location: ' ',
    listingType: '',
    propertyType: '',
    minPrice: '',
    maxPrice: '   ',
    bedrooms: '',
    bathrooms: ' ',
    furnishingStatus: '',
    minArea: '',
    maxArea: ' ',
    sort: 'newest',
  });

  assert.deepEqual(buildListingFilter(filters), {});
  assert.equal(filters.page, 1);
});

test('a location-only search does not add numeric ranges', () => {
  const query = buildListingFilter(normalizeFilters({ location: ' Pune ' }));

  assert.deepEqual(query.$and, [
    { $or: [{ city: /Pune/i }, { location: /Pune/i }, { state: /Pune/i }, { country: /Pune/i }] },
  ]);
});

test('a minimum-price-only search applies only a lower price bound', () => {
  const query = buildListingFilter(normalizeFilters({ minPrice: '2500000' }));

  assert.deepEqual(query.$and, [{ $or: [{ currency: 'INR' }, { currency: { $exists: false } }] }, { price: { $gte: 2500000 } }]);
});

test('a maximum-price-only search applies only an upper price bound', () => {
  const query = buildListingFilter(normalizeFilters({ maxPrice: '7500000' }));

  assert.deepEqual(query.$and, [{ $or: [{ currency: 'INR' }, { currency: { $exists: false } }] }, { price: { $lte: 7500000 } }]);
});

test('multiple valid search filters remain combined', () => {
  const query = buildListingFilter(
    normalizeFilters({ location: 'Pune', minPrice: '1000000', maxPrice: '5000000', bedrooms: '2' }),
  );

  assert.equal(query.$and.length, 4);
  assert.ok(query.$and.some((clause) => clause.price?.$gte === 1000000 && clause.price?.$lte === 5000000));
  assert.ok(query.$and.some((clause) => clause.bedrooms?.$gte === 2));
  assert.ok(query.$and.some((clause) => clause.$or?.some((term) => term.city)));
});

test('invalid numeric filters are ignored and zero follows property rules', () => {
  const filters = normalizeFilters({
    minPrice: 'abc',
    maxPrice: '0',
    bedrooms: '2.5',
    bathrooms: '1.25',
    minArea: '-10',
    maxArea: 'Infinity',
  });

  assert.deepEqual(buildListingFilter(filters), {});
  assert.equal(normalizeFilters({ bedrooms: '0', bathrooms: '0.5' }).bedrooms, 0);
  assert.equal(normalizeFilters({ bedrooms: '0', bathrooms: '0.5' }).bathrooms, 0.5);
});

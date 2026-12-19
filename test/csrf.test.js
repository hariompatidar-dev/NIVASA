const test = require('node:test');
const assert = require('node:assert/strict');
const { csrfTokenMatches } = require('../utils/csrf.js');

test('accepts the matching session token', () => {
  assert.equal(csrfTokenMatches('session-token-123', 'session-token-123'), true);
});

test('rejects absent, changed and differently sized tokens', () => {
  assert.equal(csrfTokenMatches('session-token-123', undefined), false);
  assert.equal(csrfTokenMatches('session-token-123', 'session-token-124'), false);
  assert.equal(csrfTokenMatches('session-token-123', 'short'), false);
});

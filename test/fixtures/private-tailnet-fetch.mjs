import assert from 'node:assert/strict';

const fetchPrivateFixture = globalThis.fetch;
const loopback = new URL(process.env.HEXIGRID_TEST_PRIVATE_ORIGIN);
assert.equal(loopback.hostname, '127.0.0.1');
assert.equal(loopback.protocol, 'http:');

// Only CLI fixture requests to the synthetic private host are mapped to the
// owned listener. Production still requires the real HTTPS private origin.
globalThis.fetch = (url, init) => {
  const request = new URL(url);
  assert.equal(request.origin, 'https://qa.example.ts.net');
  return fetchPrivateFixture(loopback.origin + request.pathname + request.search, init);
};

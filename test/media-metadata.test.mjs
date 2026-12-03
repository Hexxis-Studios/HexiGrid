import assert from 'node:assert/strict';
import test from 'node:test';
import { downloadMetadataArtwork, lookupMediaMetadata } from '../public/media-metadata.mjs';

test('media lookup normalizes show information and only fetches an episode when selected', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return Response.json(calls.length === 1
      ? [{ show: { id: 4, name: 'QA title', summary: '<p>Some &amp; more</p>', url: 'http://www.tvmaze.com/shows/4', image: { medium: 'http://elsewhere.invalid/a.png' } } }]
      : { name: 'QA episode', summary: 'QA' });
  });
  const { matches } = await lookupMediaMetadata({ provider: 'tvmaze', query: 'QA title' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].searchParams.get('q'), 'QA title');
  assert.equal(matches[0].summary, 'Some & more');
  assert.equal(matches[0].image, '');
  assert.match(matches[0].source, /^https:/);
  const { episode } = await lookupMediaMetadata({ provider: 'tvmaze', showId: 4, season: 2, episode: 3 });
  assert.deepEqual(episode, { season: 2, number: 3, title: 'QA episode', summary: 'QA' });
  assert.equal(calls[1].pathname, '/shows/4/episodebynumber');
});

test('artwork follows only approved HTTPS provider redirects', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 302, headers: { location: 'https://unapproved.invalid/art.png' } }));
  await assert.rejects(downloadMetadataArtwork('https://unapproved.invalid/art.png', { host: true }), /supported image/);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(downloadMetadataArtwork('https://coverartarchive.org/release/qa/front-250', { host: true }), /could not be downloaded/);
  assert.equal(fetch.mock.callCount(), 1);
});

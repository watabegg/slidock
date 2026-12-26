import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  encodeDeckPath,
  isCanonicalBasePath,
  isResourcePathWithinBase,
  normalizeBasePath,
  parseRemoteSiteUrl,
  validatePlayerDocument,
} from '../dist/contracts/index.js';

const { vectors, playerDocuments } = JSON.parse(
  await readFile(new URL('./fixtures/subpath.json', import.meta.url), 'utf8'),
);

test('site URL parser matches the frozen corpus', async (t) => {
  assert.equal(vectors.length, 66);
  for (const { id, input, expected } of vectors) {
    await t.test(id, () => {
      if (expected === null) assert.throws(() => parseRemoteSiteUrl(input));
      else assert.deepEqual(parseRemoteSiteUrl(input), expected);
    });
  }
});

test('basePath and deck URL helpers keep mount case and encode each deck segment', () => {
  assert.equal(normalizeBasePath(), '/');
  assert.equal(normalizeBasePath('/Repo/slides'), '/Repo/slides/');
  assert.equal(isCanonicalBasePath('/Repo/slides'), false);
  assert.equal(isCanonicalBasePath('/Repo/slides/'), true);
  assert.equal(isCanonicalBasePath('/Repo/../'), false);
  assert.equal(encodeDeckPath('Group One/日本語'), 'Group%20One/%E6%97%A5%E6%9C%AC%E8%AA%9E');
});

test('resource request validation checks the raw and decoded mount path', () => {
  for (const path of [
    '/slides/',
    '/slides/_profiles/g/a.js',
    '/slides/Group%20One/%E3%81%82.png',
  ]) {
    assert.equal(isResourcePathWithinBase(path, '/slides/'), true, path);
  }
  for (const path of [
    '/slides',
    '/slides2/a',
    '/Slides/a',
    '/%73lides/a',
    '//slides/a',
    '/slides//a',
    '/slides/a b',
    '/slides/a?b',
    '/slides/a#b',
    '/slides/a\\b',
    '/slides/a%2Fb',
    '/slides/a%5cb',
    '/slides/%252e%252e/a',
    '/slides/../a',
    '/slides/%2e%2e/a',
    '/slides/./a',
    '/slides/%00',
    '/slides/%1f',
    '/slides/%7f',
    '/slides/%ZZ',
    '/slides/%E3%81',
  ]) {
    assert.equal(isResourcePathWithinBase(path, '/slides/'), false, path);
  }
  assert.equal(isResourcePathWithinBase('/asset.png', '/'), true);
  assert.equal(isResourcePathWithinBase('/slides/file', '/slides'), false);
});

test('native player documents match the shared wire and normalization fixtures', async (t) => {
  for (const { id, document, expectedBasePath, expected } of playerDocuments) {
    await t.test(id, () => {
      if (expected === null) {
        assert.throws(() => validatePlayerDocument(document, { expectedBasePath }));
      } else {
        assert.deepEqual(validatePlayerDocument(document, { expectedBasePath }), expected);
        assert.deepEqual(validatePlayerDocument(document), expected);
      }
    });
  }
});

test('v3 enforces the exact entry and safe u32 click totals', () => {
  const { document } = playerDocuments.find(({ id }) => id === 'static-slides');
  const [deck] = document.decks;
  const validate = (overrides) =>
    validatePlayerDocument({ ...document, decks: [{ ...deck, ...overrides }] });

  assert.throws(
    () => validatePlayerDocument(document, { expectedBasePath: '/slides' }),
    /expectedBasePath must be canonical/,
  );
  for (const entry of [
    '/slides2/topic/deep/1/',
    '/topic/deep/1/',
    '/slides/topic/deep/2/',
    '/slides/topic/deep/{page}/',
    '/slides/%74opic/deep/1/',
    '/slides/topic/deep/1/?clicks=0',
    '/slides/topic/deep/1/#slide',
    'https://slides.test/slides/topic/deep/1/',
  ])
    assert.throws(() => validate({ entry }), /entry must be exactly/);
  for (const total of ['0', -1, 1.5, 0x1_0000_0000, null])
    assert.throws(() => validate({ clickTotals: [total] }), /u32 integer/);
  assert.deepEqual(
    validate({ clickTotals: [0, 0xffff_ffff] }).decks[0].clickTotals,
    [0, 0xffff_ffff],
  );
  assert.throws(
    () => validate({ routing: { kind: 'directory-index', path: '/{page}/' } }),
    /routing must be/,
  );
  assert.throws(() => validate({ 'revision-query': true }), /must not include revision-query/);
});

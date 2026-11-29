import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_ASSET_NAME_BYTES,
  MAX_PUBLICATION_ASSETS,
  createHubServer,
  preparePublication,
  validatePublicationInput,
} from '../dist/index.js';
import { MAX_PUBLISH_BODY_BYTES } from '../dist/storage.js';
import { jobOptions } from './jobs-support.mjs';
import { memoryOptions } from './support.mjs';

const assetsOfSize = (size) =>
  Object.fromEntries(Array.from({ length: size }, (_, index) => [`${index}.txt`, '']));
const markdown = '# Limits';
const deckId = 'deck';
const requestError = { status: 400, phase: 'request' };

test('counts empty assets and limits the complete relative path including its extension', () => {
  assert.equal(MAX_PUBLICATION_ASSETS, 128);
  assert.equal(MAX_ASSET_NAME_BYTES, 240);
  const assets = assetsOfSize(128);
  assert.deepEqual(validatePublicationInput(deckId, { markdown, assets }).assets, assets);
  assert.throws(
    () => validatePublicationInput(deckId, { markdown, assets: assetsOfSize(129) }),
    requestError,
  );

  const nestedName = (length) => `nested/sub/${'x'.repeat(length - 15)}.svg`;
  const name = nestedName(240);
  assert.equal(new TextEncoder().encode(name).length, 240);
  assert.deepEqual(validatePublicationInput(deckId, { markdown, assets: { [name]: '' } }).assets, {
    [name]: '',
  });
  assert.throws(
    () => validatePublicationInput(deckId, { markdown, assets: { [nestedName(241)]: '' } }),
    requestError,
  );
});

test('synchronous and queued publication reject excessive assets before reservation or writes', async () => {
  const fixture = jobOptions();
  const server = createHubServer(fixture.options);
  const assets = assetsOfSize(33_460);
  for (const path of [`/api/decks/${deckId}`, '/api/jobs']) {
    const input = {
      markdown,
      assets,
      ...(path === '/api/jobs' && {
        deckId,
        jobId: '550e8400-e29b-41d4-a716-000000000000',
        viewToken: 'A'.repeat(43),
      }),
    };
    const body = JSON.stringify(input);
    assert.ok(Buffer.byteLength(body) < MAX_PUBLISH_BODY_BYTES);
    const response = await server.fetch(
      new Request(`http://localhost:4180${path}`, {
        method: 'POST',
        headers: { authorization: 'Bearer publish-secret' },
        body,
      }),
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: 'At most 128 assets are supported',
      phase: 'request',
    });
    assert.equal(fixture.generations.size, 0);
    assert.equal(fixture.records.size, 0);
    assert.deepEqual(fixture.calls, []);
  }
});

test('preparation rejects an oversized saved input before runtime or artifact work', async () => {
  const { options, calls } = memoryOptions();
  const hooks = {
    phase() {
      assert.fail('Preparation should not begin');
    },
  };
  await assert.rejects(
    preparePublication(options, deckId, { markdown, assets: assetsOfSize(129) }, undefined, hooks),
    requestError,
  );
  assert.deepEqual(calls, []);
});

test('the synchronous body size boundary still applies to otherwise valid input', async () => {
  const { options, generations } = memoryOptions();
  const server = createHubServer(options);
  const body = (size) => {
    const input = { markdown, assets: { 'nested/fixture.txt': '' } };
    input.assets['nested/fixture.txt'] = 'x'.repeat(size - JSON.stringify(input).length);
    return JSON.stringify(input);
  };
  const request = (size) =>
    new Request(`http://localhost/api/decks/${deckId}`, { method: 'POST', body: body(size) });
  const oversized = await server.fetch(request(MAX_PUBLISH_BODY_BYTES + 1));
  assert.equal(oversized.status, 400);
  assert.deepEqual(await oversized.json(), {
    error: 'Request body is too large',
    phase: 'request',
  });
  assert.equal(generations.size, 0);
  const exact = await server.fetch(request(MAX_PUBLISH_BODY_BYTES));
  assert.equal(exact.status, 200);
  const manifest = await exact.json();
  const asset = await server.fetch(
    new Request(
      `http://localhost/releases/${deckId}/${manifest.revision}/assets/nested/fixture.txt`,
    ),
  );
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /^x+$/);
});

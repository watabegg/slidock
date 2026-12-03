import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

test('the library pages the native catalog and keeps thumbnails within the viewer base', async () => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/library.ts', import.meta.url))],
    bundle: true,
    format: 'iife',
    globalName: 'library',
    platform: 'browser',
    write: false,
  });
  const origin = 'http://127.0.0.1:4181';
  const basePath = '/slides/';
  const thumbnails = [
    'thumbnails/topic.png',
    '/slides/thumbnails/Group%20One.png',
    '/slides2/thumbnails/topic.png',
    `${origin}/slides/thumbnails/%2e%2e/topic.png`,
    'https://example.test/slides/thumbnails/topic.png',
  ];
  const published = thumbnails.map((src, index) => ({
    id: `topic/${index}`,
    title: `Talk ${index}`,
    entry: `/slides/topic/${index}/1/`,
    revision: 'revision',
    runtimeVersion: '53.0.0',
    theme: 'default',
    profile: 'default',
    categoryPath: ['Talks'],
    frontmatter: {},
    pages: 1,
    thumbnail: { src, width: 1200, height: 675 },
  }));
  const cursors = [];
  const source = vm.createContext({
    URL,
    URLSearchParams,
    AbortSignal,
    document: { querySelector: () => null },
    window: {
      __TAURI__: {
        core: {
          invoke: async (method, { cursor }) => {
            assert.equal(method, 'catalog_page');
            cursors.push(cursor);
            return JSON.stringify({
              schemaVersion: 1,
              categories: [],
              ...(cursor === null
                ? { cursor: 'next&part', decks: published.slice(0, 1) }
                : { decks: published.slice(1) }),
            });
          },
        },
      },
    },
  });
  vm.runInContext(
    `class Response {
      ok = true;
      constructor(body) { this.body = body; }
      async json() { return JSON.parse(this.body); }
    }
    ${outputFiles[0].text}`,
    source,
  );
  const ready = new Promise((resolve, reject) => {
    source.library.mountLibrary({
      origin,
      basePath,
      decks: published.map(({ id }) => ({ id, clickTotals: [0] })),
      titlesChanged() {},
      render(vm) {
        if (vm.status === 'ready') resolve(vm);
        if (vm.status === 'error') reject(new Error('catalog load failed'));
      },
    });
  });
  const { groups } = await ready;
  assert.deepEqual(cursors, [null, 'next&part']);
  assert.equal(groups[0].label, 'Talks');
  assert.deepEqual(
    Array.from(groups[0].cards, (card) => card.thumbnailUrl),
    [
      `${origin}/slides/thumbnails/topic.png`,
      `${origin}/slides/thumbnails/Group%20One.png`,
      null,
      null,
      null,
    ],
  );
});

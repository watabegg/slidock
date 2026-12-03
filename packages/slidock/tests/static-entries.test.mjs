import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validatePlayerDocument } from '@slidock/protocol/contracts';
import { staticEntryPaths } from '@slidock/slidev-adapter/static-runtime';
import {
  checkOutputPaths,
  normalizeNativePlayback,
  staticEntryHtml,
  validateStaticDeckId,
} from '../src/node/internal/static-entries.mjs';
import { createServer } from '../dist/node/internal/serve.mjs';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const bin = fileURLToPath(new URL('../dist/node/bin/slidock.js', import.meta.url));

const context = {
  version: 1,
  basePath: '/slides/',
  deckId: 'talk',
  pageCount: 2,
  features: { presenter: true, print: true, browserExporter: true },
};

test('static route inventory follows independent feature switches', () => {
  assert.deepEqual(staticEntryPaths(context), [
    'talk/index.html',
    'talk/1/index.html',
    'talk/2/index.html',
    'talk/entry/index.html',
    'talk/overview/index.html',
    'talk/notes/index.html',
    'talk/notes-edit/index.html',
    'talk/presenter/index.html',
    'talk/presenter/1/index.html',
    'talk/presenter/2/index.html',
    'talk/print/index.html',
    'talk/presenter/print/index.html',
    'talk/export/index.html',
    'talk/export/1/index.html',
    'talk/export/2/index.html',
  ]);
  assert.deepEqual(
    staticEntryPaths({
      ...context,
      features: { presenter: false, print: true, browserExporter: false },
    }),
    [
      'talk/index.html',
      'talk/1/index.html',
      'talk/2/index.html',
      'talk/print/index.html',
      'talk/presenter/print/index.html',
    ],
  );
});

test('context is escaped and precedes the classic bootstrap and Vite module', () => {
  const html = staticEntryHtml(
    '<head><script type="module" src="/slides/assets/main.js"></script></head>',
    { ...context, deckId: '</script\u2028\u2029' },
    '/slides/_slidock/assets/entry-bootstrap.js',
  );
  const inline = html.match(/window\.__slidockStaticEntry=(.+);<\/script>/)?.[1];
  assert.equal(JSON.parse(inline).deckId, '</script\u2028\u2029');
  assert(inline.includes('\\u003c/script\\u2028\\u2029'));
  assert(html.indexOf('window.__slidockStaticEntry') < html.indexOf('entry-bootstrap.js'));
  assert(html.indexOf('entry-bootstrap.js') < html.indexOf('type="module"'));
});

test('static IDs and path trie detect reserved, case, Unicode, and file/directory conflicts', () => {
  for (const id of [
    '_PROFILES/talk',
    'favicon.svg/deck',
    'talk/Con.md',
    'AUX',
    'group/Lpt9',
    'trailing.',
    'trailing ',
    'back\\slash',
  ])
    assert.throws(() => validateStaticDeckId(id), /invalid static path|reserved output path/);
  for (const [a, b] of [
    ['talk/1/index.html', 'talk/1/index.html'],
    ['talk/overview/index.html', 'talk/overview/index.html'],
    ['Talk/1/index.html', 'talk/1/index.html'],
    ['café/talk/index.html', 'cafe\u0301/talk/index.html'],
    ['covers/talk.svg', 'covers/talk.svg/child.svg'],
  ]) {
    assert.throws(
      () =>
        checkOutputPaths([
          { path: a, owner: 'first' },
          { path: b, owner: 'second' },
        ]),
      /Static output collision: second .* conflicts with first/,
    );
  }
  checkOutputPaths([
    { path: 'talk/1/index.html', owner: 'first' },
    { path: 'talk/2/index.html', owner: 'first' },
    { path: 'talk/topic/index.html', owner: 'second' },
  ]);
  assert.equal(normalizeNativePlayback(undefined, '/slides/'), 'static');
  assert.equal(normalizeNativePlayback('legacy', '/'), 'legacy');
  for (const value of [null, 'unknown'])
    assert.throws(() => normalizeNativePlayback(value, '/'), /nativePlayback/);
  assert.throws(() => normalizeNativePlayback('legacy', '/slides/'), /requires basePath/);
});

async function runBuild(cwd) {
  const child = spawn(process.execPath, [bin, 'build', '--json'], { cwd });
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding('utf8').on('data', (chunk) => {
      output += chunk;
    });
  const status = await new Promise((resolve, reject) => {
    child.once('close', resolve);
    child.once('error', reject);
  });
  return { status, output };
}

for (const version of ['52.15.2', '53.0.0']) {
  for (const basePath of ['/', '/slides/']) {
    test(
      `slidock build exports directory indexes on Slidev ${version} at ${basePath}`,
      { timeout: 240_000 },
      async (t) => {
        const root = await mkdtemp(join(tmpdir(), 'slidock-static-'));
        t.after(() => rm(root, { recursive: true, force: true }));
        const sourceRoot = join(root, 'slides');
        const outDir = join(root, 'site');
        const definitions = [
          { id: 'topic/talk', presenter: true },
          { id: 'Group One/disabled', presenter: false },
        ];
        for (const { id, presenter } of definitions) {
          await mkdir(join(sourceRoot, id), { recursive: true });
          await writeFile(
            join(sourceRoot, id, 'slides.md'),
            `---\npresenter: ${presenter}\ndownload: true\nbrowserExporter: true\nfonts:\n  provider: none\n---\n# First\n\n<div v-click>One</div>\n\n<!-- PRIVATE_NOTE_STATIC_TEST -->\n\n---\n\n# Second\n`,
          );
        }
        const config = {
          sourceRoot,
          outDir,
          basePath,
          dependencyRoot:
            version === '52.15.2' ? join(repository, 'examples/slidev52') : repository,
        };
        const configFile = join(root, 'slidock.config.json');
        await writeFile(configFile, JSON.stringify(config));
        const result = await runBuild(root);
        assert.equal(result.status, 0, result.output);

        const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'));
        const catalog = JSON.parse(await readFile(join(outDir, 'catalog.json'), 'utf8'));
        const rawNative = JSON.parse(await readFile(join(outDir, 'native-player.json'), 'utf8'));
        const native = validatePlayerDocument(rawNative, { expectedBasePath: basePath });
        assert.equal(native.schemaVersion, 3);
        assert.equal(native.decks.length, 1);
        assert.equal(native.decks[0].entry, basePath + 'topic/talk/1/');
        assert.deepEqual(native.decks[0].clickTotals, [1, 0]);
        assert.equal(native.unsupportedDecks[0].id, 'Group One/disabled');
        assert.equal(manifest.basePath, basePath);
        assert.deepEqual(manifest.staticRoutes, { kind: 'directory-index', version: 1 });
        assert.equal(manifest.groups.length, 2);
        assert.equal((await readdir(join(outDir, '_slidock/assets'))).length, 1);

        for (const { id, presenter } of definitions) {
          const deck = manifest.decks.find((entry) => entry.id === id);
          const encoded = id.split('/').map(encodeURIComponent).join('/');
          assert.equal(deck.runtimeVersion, version);
          assert.equal(deck.entry, basePath + encoded + '/1/');
          assert.equal(catalog.decks.find((item) => item.id === id).entry, deck.entry);
          assert(!Object.hasOwn(deck, 'sourcePath'));
          const entry = {
            ...context,
            basePath,
            deckId: id,
            features: { ...context.features, presenter },
          };
          const expected = staticEntryPaths(entry);
          assert.equal(expected.length, presenter ? 15 : 8);
          for (const file of expected) {
            const html = await readFile(join(outDir, file), 'utf8');
            assert(Buffer.byteLength(html) <= 4096, file);
            assert(html.includes(`window.__slidockStaticEntry=${JSON.stringify(entry)};`));
            assert(!html.includes('__nativeSlidevBridge'));
            const scriptUrl = html.match(/src="([^"]+entry-bootstrap\.[a-f0-9]+\.js)"/)?.[1];
            assert(scriptUrl.startsWith(basePath + '_slidock/assets/'));
            await stat(join(outDir, scriptUrl.slice(basePath.length)));
          }
          if (!presenter) await assert.rejects(stat(join(outDir, id, 'overview/index.html')));
        }

        const server = createServer(outDir);
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        t.after(() => new Promise((resolve) => server.close(resolve)));
        const site = `http://127.0.0.1:${server.address().port}${basePath}`;
        const query = '?clicks=2&x=a%2Bb&x=a+b&x=a%20b';
        const redirect = await fetch(site + 'topic/talk/2' + query, { redirect: 'manual' });
        assert.equal(redirect.status, 301);
        assert.equal(redirect.headers.get('location'), basePath + 'topic/talk/2/' + query);
        assert.equal((await fetch(site + 'Group%20One/disabled/presenter/print/')).status, 200);
        for (const path of [
          'topic/talk/3/',
          'topic/talk/01/',
          'Group%20One/disabled/overview/',
          'assets/missing.js',
        ]) {
          const missing = await fetch(site + path);
          assert.equal(missing.status, 404);
          assert.match(await missing.text(), /<h1>Not Found<\/h1>/);
        }

        if (version === '53.0.0' && basePath === '/slides/') {
          const receiptPath = outDir + '.receipt.json';
          const receipt = await readFile(receiptPath);
          const previousPlayer = await readFile(join(outDir, 'native-player.json'));
          await writeFile(
            configFile,
            JSON.stringify({
              ...config,
              decks: [
                { id: 'talk', entry: join(sourceRoot, 'topic/talk/slides.md') },
                { id: 'talk/1', entry: join(sourceRoot, 'Group One/disabled/slides.md') },
              ],
            }),
          );
          const collision = await runBuild(root);
          assert.equal(collision.status, 1, collision.output);
          assert.match(collision.output, /Static output collision.*talk\/1\/index\.html/);
          assert.deepEqual(await readFile(receiptPath), receipt);
          assert.deepEqual(await readFile(join(outDir, 'native-player.json')), previousPlayer);
        }
      },
    );
  }
}

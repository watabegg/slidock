import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-chromium';
import { frameworkArtifacts, frameworkVersion, packFramework } from './pack-framework.mjs';
import { installConsumer, openRegistry } from './verify-packed-framework.mjs';
import { assertNativePlayback } from './static-subpath/browser-native.mjs';
import { close, listen, staticServer } from './static-subpath/static-server.mjs';

const output = resolve(process.env.SLIDOCK_STATIC_EVIDENCE ?? 'artifacts/static-subpath');
const bridgeController = new URL('../apps/slive/dist/frame-controller.js', import.meta.url);
const browserAssertions = new URL('./static-subpath/browser-assertions.mjs', import.meta.url);
const deckIds = ['welcome', 'topic/deep', 'disabled'];
const versions = ['53.0.0', '52.15.2'];
const basePaths = ['/slides/', '/', '/repo/slides/'];
const execute = promisify(execFile);

async function writeJson(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function keyFor(version, base) {
  return version + '-' + (base.slice(1, -1).replaceAll('/', '-') || 'root');
}

function slide(id, page) {
  return `# ${page === 1 ? 'First' : 'Page ' + page} ${id}

${page === 1 ? '![local](./image.svg)\n' : ''}
<div v-click>Click one</div>
<div v-click>Click two</div>

${
  page === 1
    ? `<button @click="count++">Pointer counter {{ count }}</button>

<script setup>
import { ref } from 'vue'
const count = ref(0)
</script>

<style>
@font-face { font-family: FixtureLocal; src: url('./font.ttf'); }
h1 { font-family: FixtureLocal; }
</style>

<!-- PRIVATE_NOTE_STATIC_SUBPATH -->`
    : ''
}`;
}

async function fixture(source, requireConsumer) {
  const requireSlidev = createRequire(requireConsumer.resolve('@slidev/cli/package.json'));
  const font = join(
    dirname(requireSlidev.resolve('katex/package.json')),
    'dist/fonts/KaTeX_Main-Regular.ttf',
  );
  for (const id of deckIds) {
    const deck = join(source, id);
    await mkdir(deck, { recursive: true });
    await cp(font, join(deck, 'font.ttf'));
    await writeFile(
      join(deck, 'image.svg'),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 80">
  <rect width="160" height="80" fill="#1c6777"/>
  <text x="15" y="48" fill="white">Local image</text>
  <!-- ${'fixture '.repeat(600)} -->
</svg>`,
    );
    await writeFile(
      join(deck, 'slides.md'),
      `---
title: Subpath ${id}
presenter: ${id !== 'disabled'}
browserExporter: true
download: true
wakeLock: false
transition: none
fonts:
  provider: none
---
${slide(id, 1)}

---

${slide(id, 2)}
`,
    );
  }
}

async function runBuild(cli, project, evidence, name) {
  const args = [cli, 'build', '--json'];
  let result;
  try {
    result = {
      ...(await execute(process.execPath, args, { cwd: project, maxBuffer: 16 * 1024 * 1024 })),
      code: 0,
    };
  } catch (error) {
    result = { stdout: error.stdout, stderr: error.stderr, code: error.code, signal: error.signal };
  }
  await writeJson(join(evidence, name + '.json'), {
    command: [process.execPath, ...args],
    ...result,
  });
  return result;
}

function sizeSummary(entries) {
  return {
    count: entries.length,
    bytes: entries.reduce((total, entry) => total + entry.bytes, 0),
    gzip: entries.reduce((total, entry) => total + entry.gzip, 0),
  };
}

async function measure(site) {
  const records = [];
  for (const file of await readdir(site, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const absolute = join(file.parentPath, file.name);
    const path = absolute.slice(site.length + 1).replaceAll('\\', '/');
    const bytes = await readFile(absolute);
    assert.equal(bytes.includes('PRIVATE_NOTE_STATIC_SUBPATH'), false, path);
    records.push({ path, bytes: bytes.length, gzip: gzipSync(bytes).length });
  }
  const stubs = records.filter(
    ({ path }) => path.endsWith('/index.html') && deckIds.some((id) => path.startsWith(id + '/')),
  );
  return {
    all: sizeSummary(records),
    stubs: sizeSummary(stubs),
    maxStub: Math.max(0, ...stubs.map(({ bytes }) => bytes)),
    shared: sizeSummary(
      records.filter(({ path }) => path.includes('/assets/') || path === 'favicon.svg'),
    ),
  };
}

async function verifyBrowser({ browser, key, base, site, manifest, native, evidence }) {
  const docroot = join(evidence, 'www');
  await rm(docroot, { recursive: true, force: true });
  await mkdir(docroot, { recursive: true });
  await cp(site, join(docroot, base.slice(1)), { recursive: true });
  await cp(browserAssertions, join(docroot, 'route-assertions.mjs'));
  await cp(bridgeController, join(docroot, 'frame-controller.js'));
  await writeFile(join(docroot, 'browser.html'), '<!doctype html><meta charset="utf-8"><body>');
  await writeFile(
    join(docroot, 'native.html'),
    `<!doctype html><meta charset="utf-8"><style>
    iframe { position: absolute; width: 960px; height: 540px; border: 0; }
    .native-standby { opacity: 0; pointer-events: none; }
  </style><body class="audience"><div><iframe></iframe></div>`,
  );
  const requests = [];
  const server = staticServer(docroot, requests);
  const controllerHost = staticServer(docroot);
  const origin = await listen(server);
  const parentOrigin = await listen(controllerHost);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const evidenceData = { key, requests, errors: [], consoleErrors: [] };
  page.on('pageerror', (error) => evidenceData.errors.push(String(error)));
  // boot().catch(showStartupError) handles exceptions, so pageerror alone misses them.
  page.on('console', (message) => {
    if (message.type() === 'error')
      evidenceData.consoleErrors.push({ text: message.text(), location: message.location() });
  });
  try {
    const query = '?clicks=2&x=a%2Bb&x=a+b&x=a%20b';
    const redirect = await fetch(origin + base + 'welcome/1' + query, { redirect: 'manual' });
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get('location'), base + 'welcome/1/' + query);
    await page.goto(origin + '/browser.html');
    await page.evaluate(() => localStorage.setItem('slidev-wake-lock', 'false'));
    evidenceData.routes = await page.evaluate(
      async (caseData) => {
        const { assertBrowserRoutes } = await import('/route-assertions.mjs');
        return assertBrowserRoutes(caseData);
      },
      { base, manifest },
    );
    assert.deepEqual(
      evidenceData.routes.filter(({ status }) => status === 'FAIL'),
      [],
    );
    evidenceData.native = await assertNativePlayback(page, parentOrigin, origin, native, requests);
    assert.deepEqual(evidenceData.errors, []);
    await page.screenshot({ path: join(evidence, 'chromium.png') });
    evidenceData.status = 'passed';
  } catch (error) {
    evidenceData.status = 'failed';
    evidenceData.failure = String(error);
    evidenceData.messages = await page
      .evaluate(() => window.playback?.messages)
      .catch(() => undefined);
    await page.screenshot({ path: join(evidence, 'chromium-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await writeJson(join(evidence, 'browser.json'), evidenceData);
    await page.close();
    await close(controllerHost);
    await close(server);
  }
}

async function verifyMatrix(browser, consumer, version) {
  const requireConsumer = createRequire(join(consumer.root, 'package.json'));
  const cli = join(
    consumer.packages.framework.path,
    consumer.packages.framework.manifest.bin.slidock,
  );
  const project = consumer.root;
  const source = join(project, 'slides');
  await fixture(source, requireConsumer);
  const settings = join(project, 'slidock.config.json');
  const config = {
    sourceRoot: source,
    dependencyRoot: project,
    theme: dirname(requireConsumer.resolve('@slidev/theme-default/package.json')),
    compatibilityGroups: true,
    offline: true,
    thumbnails: 'none',
  };

  async function build(key, overrides, verify) {
    const evidence = join(output, key);
    const site = join(evidence, 'site');
    await mkdir(evidence, { recursive: true });
    await writeJson(settings, { ...config, outDir: site, ...overrides });
    const result = await runBuild(cli, project, evidence, 'build');
    assert.equal(result.code, 0, result.stderr + result.stdout);
    const manifest = await readJson(join(site, 'manifest.json'));
    const native = await readJson(join(site, 'native-player.json'));
    const catalog = await readJson(join(site, 'catalog.json'));
    const size = await measure(site);
    const data = { key, site, manifest, native, catalog, size, evidence };
    await writeJson(join(evidence, 'site.json'), data);
    console.log(key, JSON.stringify(size));
    await verify(data);
    return data;
  }

  const matrix = [];
  for (const base of basePaths) {
    matrix.push(
      await build(keyFor(version, base), { basePath: base }, async (data) => {
        const { manifest, native, catalog, size } = data;
        assert.equal(manifest.basePath, base);
        assert.deepEqual(manifest.staticRoutes, { kind: 'directory-index', version: 1 });
        assert.equal(native.schemaVersion, 3);
        assert.equal(native.basePath, base);
        assert.ok(manifest.groups.length >= 2);
        assert.ok(manifest.groups.every(({ runtimeVersion }) => runtimeVersion === version));
        for (const deck of [...catalog.decks, ...native.decks])
          assert.equal(deck.entry, `${base}${deck.id}/1/`);
        assert.equal(size.stubs.count, 38);
        assert.ok(size.maxStub <= 4096);
        const page = await readFile(join(data.site, 'topic/deep/2/index.html'), 'utf8');
        assert.match(page, /entry-bootstrap\.[a-f0-9]+-offline-[a-f0-9]{64}\.js/);
        await verifyBrowser({ browser, base, ...data });
      }),
    );
  }
  if (version !== versions[0]) return;

  await build(
    keyFor(version, '/') + '-legacy',
    { nativePlayback: 'legacy' },
    ({ manifest, native }) => {
      assert.equal(manifest.basePath, undefined);
      assert.equal(manifest.staticRoutes, undefined);
      assert.equal(native.schemaVersion, 1);
      for (const deck of native.decks) {
        assert.equal(deck.entry, `/${deck.id}/1`);
        assert.equal(deck.routing, undefined);
      }
    },
  );

  const original = matrix[0];
  const digest = async (path) =>
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  const paths = [
    join(original.site, 'manifest.json'),
    join(original.site, 'welcome/1/index.html'),
    original.site + '.receipt.json',
  ];
  const hashes = await Promise.all(paths.map(digest));
  await mkdir(join(source, 'welcome/1'));
  for (const file of ['slides.md', 'image.svg', 'font.ttf'])
    await cp(join(source, 'welcome', file), join(source, 'welcome/1', file));
  await writeJson(settings, { ...config, outDir: original.site, basePath: '/slides/' });
  const collision = await runBuild(cli, project, original.evidence, 'collision');
  assert.notEqual(collision.code, 0);
  assert.match(collision.stdout + collision.stderr, /collision.*welcome\/1/is);
  assert.deepEqual(await Promise.all(paths.map(digest)), hashes);
  await rm(join(source, 'welcome/1'), { recursive: true });

  for (const id of deckIds) {
    const path = join(source, id, 'slides.md');
    await writeFile(path, (await readFile(path, 'utf8')) + '\n---\n\n# Third\n\n---\n\n# Fourth\n');
  }
  await build(keyFor(version, '/slides/') + '-p4', { basePath: '/slides/' }, async ({ size }) => {
    assert.equal(size.stubs.count - original.size.stubs.count, 16);
    assert.ok(size.maxStub <= 4096);
  });

  await mkdir(join(project, 'empty'));
  await build(
    keyFor(version, '/slides/') + '-empty',
    { basePath: '/slides/', sourceRoot: join(project, 'empty'), allowEmpty: true },
    ({ native, catalog, manifest }) => {
      assert.equal(native.schemaVersion, 3);
      assert.deepEqual(native.decks, []);
      assert.deepEqual(catalog.decks, []);
      assert.equal(manifest.staticRoutes.kind, 'directory-index');
    },
  );
}

await mkdir(output, { recursive: true });
const temporary = await mkdtemp(join(tmpdir(), 'slidock-static-consumer-'));
const pack = await packFramework(join(frameworkArtifacts, 'packed', 'static-subpath'));
await writeJson(join(output, 'pack-report.json'), pack.report);
const { server, url } = await openRegistry(pack.report, pack.tarballRoot);
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE,
  });
  console.log('Framework', frameworkVersion, 'Chromium', browser.version());
  for (const version of versions) {
    const root = join(temporary, version);
    const consumer = await installConsumer({
      root,
      manager: 'npm',
      registryUrl: url,
      slidevVersion: version,
      lockDestination: join(output, `consumer-${version}-lock.json`),
    });
    await verifyMatrix(browser, consumer, version);
    await rm(root, { recursive: true, force: true });
  }
} finally {
  await browser?.close();
  await close(server);
  await rm(temporary, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { normalizeHubConfig } from '../dist/node/config.js';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
const runtimeUrl = import.meta.resolve('@slidock/slidev-adapter/runtime');
// Exercise the real 52 build and filesystem on Linux, substituting only the
// cross-drive placement that needs Windows paths to be selected in production.
const runtimeFixture = `
  export * from ${JSON.stringify(runtimeUrl)};
  import { normalizeModulePath } from ${JSON.stringify(runtimeUrl)};
  import { createHash } from 'node:crypto';
  import { join } from 'node:path';
  export function slidevBuildPaths(options, version, userRoot, viteRoot) {
    const normalized = normalizeModulePath(viteRoot);
    if (normalized.includes('/node_modules/.slidev/slidock/'))
      return { userRoot: normalized, viteRoot: normalized };
    const key = createHash('sha256').update(viteRoot).digest('hex').slice(0, 16);
    const root = normalizeModulePath(join(options.userRoot, 'node_modules/.slidev/slidock', key));
    return { userRoot: root, viteRoot: root };
  }
`;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@slidock/slidev-adapter/runtime')
      return {
        url: `data:text/javascript,${encodeURIComponent(runtimeFixture)}`,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
let buildGraph;
try {
  ({ buildGraph } = await import('../dist/node/internal/graph.mjs'));
} finally {
  hooks.deregister();
}

test(
  'relocated graph roots are cleaned after repeated successful and failed builds',
  { timeout: 180_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'slidock-graph-cleanup-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const deck = join(root, 'deck');
    const slidevCache = join(deck, 'node_modules/.slidev');
    const parent = join(slidevCache, 'slidock');
    await mkdir(join(slidevCache, 'virtual'), { recursive: true });
    await writeFile(join(slidevCache, 'virtual/keep.ts'), 'export default 1;');
    await writeFile(join(deck, 'slides.md'), '# Cleanup fixture\n');
    const config = await normalizeHubConfig({
      baseDir: repository,
      sourceRoot: deck,
      dependencyRoot: join(repository, 'examples/slidev52'),
      outDir: join(root, 'published'),
      offline: false,
      thumbnails: 'none',
      decks: [{ id: 'deck', entry: join(deck, 'slides.md') }],
    });
    const sibling = join(parent, 'other-job');
    await mkdir(sibling, { recursive: true });
    await writeFile(join(sibling, 'index.html'), 'other job');
    for (const keepSibling of [true, false]) {
      if (!keepSibling) await rm(sibling, { recursive: true });
      for (const fail of [false, true]) {
        const workDir = join(root, `work-${keepSibling}-${fail}`);
        const job = { ...config, workDir };
        if (fail) job.frontendEntry = join(root, 'missing-frontend.ts');
        if (fail) await assert.rejects(buildGraph(job), /missing-frontend/);
        else {
          const result = await buildGraph(job);
          assert.equal(result.manifest.runtimeVersion, '52.15.2');
          await access(join(result.site, 'index.html'));
        }
        if (keepSibling) {
          assert.deepEqual(await readdir(parent), ['other-job']);
          assert.equal(await readFile(join(sibling, 'index.html'), 'utf8'), 'other job');
        } else await assert.rejects(access(parent), { code: 'ENOENT' });
        assert.equal(
          await readFile(join(slidevCache, 'virtual/keep.ts'), 'utf8'),
          'export default 1;',
        );
      }
    }
  },
);

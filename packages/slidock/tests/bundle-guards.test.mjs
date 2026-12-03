import assert from 'node:assert/strict';
import { mkdtemp, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { resolveRuntime } from '@slidock/slidev-adapter/runtime';
import { untransformedGlobGuard } from '../dist/node/internal/bundle-guards.mjs';

test('generated chunks with residual glob calls fail before output is written', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'slidock-glob-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await resolveRuntime(process.cwd());
  const { build } = await import(pathToFileURL(runtime.cliRequire.resolve('vite')));
  const outDir = join(root, 'site');
  await assert.rejects(
    build({
      configFile: false,
      root,
      logLevel: 'silent',
      plugins: [
        {
          name: 'fixture',
          resolveId: (id) => (id === 'entry' ? id : undefined),
          load: (id) => (id === 'entry' ? 'console.log("entry")' : undefined),
          renderChunk: (code) => `${code}\nimport.meta.glob(["C:/theme/setup/root.ts"]);`,
        },
        untransformedGlobGuard(),
      ],
      build: { outDir, rollupOptions: { input: 'entry' }, minify: false },
    }),
    /Untransformed import\.meta\.glob in .*\.js/,
  );
  await assert.rejects(access(outDir));
});

test('guard accepts transformed chunks and checks every generated chunk', () => {
  const check = untransformedGlobGuard().generateBundle.handler;
  const chunk = (code) => ({ type: 'chunk', fileName: 'assets/setup.js', code });
  assert.doesNotThrow(() =>
    check(
      {},
      {
        main: chunk('const modules = {};'),
        asset: { type: 'asset', source: 'import.meta.glob([])' },
      },
    ),
  );
  for (const call of [
    'import.meta.glob([])',
    'import.meta . glob ([])',
    'import.meta.globEager([])',
  ])
    assert.throws(
      () => check({}, { main: chunk('console.log(1)'), lazy: chunk(call) }),
      /assets\/setup\.js/,
    );
});

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { resolveRuntime, selectSlidevUserRoot, slidevBuildPaths } from '../dist/runtime.js';

const options = {
  userRoot: 'C:/consumer/slides/welcome',
  roots: ['C:/consumer/node_modules/theme', 'C:/consumer/slides/welcome'],
  clientRoot: 'C:/consumer/node_modules/@slidev/client',
};

test('glob workspace stays unchanged on Linux and same-drive Windows', () => {
  for (const version of ['52.15.2', '53.0.0']) {
    assert.deepEqual(
      slidevBuildPaths(
        { userRoot: '/slides/deck', roots: ['/theme', '/slides/deck'], clientRoot: '/client' },
        version,
        '/build/cache/0',
        '/build/vite-root',
      ),
      { userRoot: '/build/cache/0', viteRoot: '/build/vite-root' },
    );
  }
  assert.deepEqual(slidevBuildPaths(options, '53.0.0', 'C:/build/cache/0', 'C:/build/vite-root'), {
    userRoot: 'C:/build/cache/0',
    viteRoot: 'C:/build/vite-root',
  });
  assert.equal(selectSlidevUserRoot(options, 'c:\\build\\cache\\0'), 'c:/build/cache/0');
});

test('53 places cross-drive proxies in the original deck Slidev cache', () => {
  assert.ok(win32.isAbsolute(win32.relative('D:/build/cache/0', options.roots[0])));
  const selected = slidevBuildPaths(options, '53.0.0', 'D:/build/cache/0', 'D:/build/vite-root');
  assert.deepEqual(selected, { userRoot: options.userRoot, viteRoot: 'D:/build/vite-root' });
  const proxyDirectory = win32.join(selected.userRoot, 'node_modules/.slidev/virtual');
  for (const target of options.roots)
    assert.ok(!win32.isAbsolute(win32.relative(proxyDirectory, target)));
});

test('52 aligns virtual glob base with Vite root, including same-drive builds and multiple decks', () => {
  for (const drive of ['C', 'D']) {
    const preferred = `${drive}:/build/vite-root`;
    const selected = slidevBuildPaths(options, '52.15.2', `${drive}:/build/cache/0`, preferred);
    assert.equal(selected.userRoot, selected.viteRoot);
    if (drive === 'C') assert.equal(selected.viteRoot, preferred);
    else
      assert.match(
        selected.viteRoot,
        /^C:\/consumer\/slides\/welcome\/node_modules\/\.slidev\/slidock\/[a-f0-9]{16}$/,
      );
    assert.deepEqual(
      slidevBuildPaths(
        { ...options, userRoot: 'C:/consumer/slides/second' },
        '52.15.2',
        `${drive}:/build/cache/1`,
        selected.viteRoot,
      ),
      selected,
    );
  }
});

test('clientRoot alone may be on another drive for both build versions', () => {
  const input = { ...options, clientRoot: 'D:/dependencies/@slidev/client' };
  assert.equal(selectSlidevUserRoot(input), options.userRoot);
  for (const version of ['52.15.2', '53.0.0']) {
    for (const drive of ['C', 'D']) {
      const userRoot = `${drive}:/build/cache/0`;
      const viteRoot = `${drive}:/build/vite-root`;
      assert.deepEqual(
        slidevBuildPaths(input, version, userRoot, viteRoot),
        slidevBuildPaths(options, version, userRoot, viteRoot),
      );
    }
  }
});

test('inputs on different drives or UNC shares fail with paths and a remedy', () => {
  for (const changed of [
    { roots: [...options.roots, 'D:/addons/example'] },
    { roots: ['D:/theme', options.userRoot] },
    { userRoot: 'D:/consumer/slides/welcome' },
  ]) {
    assert.throws(
      () => selectSlidevUserRoot({ ...options, ...changed }, 'D:/build'),
      (error) => {
        assert.match(error.message, /import\.meta\.glob.*same drive or UNC share/);
        assert.match(error.message, /C:\/consumer/);
        assert.match(error.message, /D:\//);
        assert.match(error.message, /Move these inputs/);
        return true;
      },
    );
  }
  const unc = {
    userRoot: '//server/share/deck',
    roots: ['//server/share/theme'],
    clientRoot: '//server/share/client',
  };
  assert.equal(selectSlidevUserRoot(unc, 'D:/build'), unc.userRoot);
  assert.throws(
    () => selectSlidevUserRoot({ ...unc, roots: ['//server/other/theme'] }),
    /same drive or UNC share/,
  );
});

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
for (const dependencyRoot of [repositoryRoot, join(repositoryRoot, 'examples/slidev52')]) {
  test(`installed Slidev glob expressions resolve to the intended Windows targets (${dependencyRoot})`, async () => {
    const runtime = await resolveRuntime(dependencyRoot);
    const dist = dirname(runtime.cliEntry);
    let source;
    for (const file of await readdir(dist)) {
      if (!file.endsWith('.mjs')) continue;
      const content = await readFile(join(dist, file), 'utf8');
      if (content.includes('function getImportGlobRelativePath(')) {
        source = content;
        break;
      }
    }
    assert.ok(source);
    const functionSource = (name) => {
      const start = source.indexOf(`function ${name}(`);
      assert.ok(start >= 0, `Slidev signature missing: ${name}`);
      return source.slice(start, source.indexOf('\n}', start) + 2);
    };
    const expressionName =
      runtime.cliVersion === '53.0.0'
        ? 'makeAbsoluteImportGlobExpression'
        : 'makeAbsoluteImportGlob';
    const expression = runInNewContext(
      `${functionSource('getImportGlobRelativePath')}\n${functionSource(expressionName)}\n${expressionName}`,
      {
        slash: (path) => path.replaceAll('\\', '/'),
        RE_WINDOWS_DRIVE: /^[a-z]:/i,
        win32,
        relative: win32.relative,
      },
    );
    const input = { ...options, clientRoot: 'E:/dependencies/@slidev/client' };
    for (const drive of ['C', 'D']) {
      const selected = slidevBuildPaths(
        input,
        runtime.cliVersion,
        `${drive}:/build/cache/0`,
        `${drive}:/build/vite-root`,
      );
      const self =
        runtime.cliVersion === '53.0.0'
          ? win32.join(selected.userRoot, 'node_modules/.slidev/virtual')
          : '/@slidev/setups/root';
      const glob = `${options.roots[0]}/setup/root.{ts,js,mts,mjs}`;
      const code = expression(self, [glob], { import: 'default' }, selected.userRoot);
      const [, globsJson, optsJson] = code.match(/^import\.meta\.glob\((\[.*\]), (\{.*\})\)$/);
      const [relativeGlob] = JSON.parse(globsJson);
      assert.ok(!win32.isAbsolute(relativeGlob), code);
      const base = runtime.cliVersion === '53.0.0' ? self : selected.viteRoot;
      if (runtime.cliVersion === '52.15.2') assert.equal(JSON.parse(optsJson).base, '/');
      assert.equal(win32.resolve(base, relativeGlob), win32.normalize(glob));
    }
  });
}

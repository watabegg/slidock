import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import test from 'node:test';
import {
  compileContract,
  patchNavControls,
  patchStaticSources,
  patchStaticRuntimeModule,
  patchThumbnailScale,
  stableJson,
} from '../dist/static-runtime.js';

test('Vite forward-slash IDs match Windows client paths for required runtime patches', () => {
  const clientRoot = win32.join('D:\\a\\slidock', 'node_modules', '@slidev', 'client');
  const moduleId = (file) => posix.join(clientRoot.replaceAll('\\', '/'), file);
  const env = patchStaticRuntimeModule({
    code: 'export const base = import.meta.env.BASE_URL;',
    id: moduleId('env.ts'),
    clientRoot,
  });
  assert.ok(env.includes('__labDeckBase'));
  assert.ok(!env.includes('import.meta.env.BASE_URL'));
  const main = patchStaticRuntimeModule({
    code: 'const base = import.meta.env.BASE_URL; app.use(router)',
    id: moduleId('setup/main.ts'),
    clientRoot,
  });
  assert.ok(main.includes('window.__slidevLabNative'));
  const homeLink = win32.join('D:\\a\\slidock', 'frontend', 'SlideHomeLink.vue');
  const nav = patchNavControls({
    code: '<script setup lang="ts">\n</script>\n<IconButton v-if="!isEmbedded" :title="isFullscreen ? \'Close fullscreen\' : \'Enter fullscreen\'" @click="toggleFullscreen">',
    id: moduleId('internals/NavControls.vue'),
    clientRoot,
    clientVersion: '53.0.0',
    homeLink,
  });
  assert.ok(nav.includes(JSON.stringify(homeLink.replaceAll('\\', '/'))));
  assert.ok(nav.includes('!isPresenter'));
  const thumbnail = patchThumbnailScale({
    code: 'return Math.min(width.value / slideWidth.value, height.value / slideHeight.value)',
    id: moduleId('internals/SlideContainer.vue'),
    clientRoot,
  });
  assert.ok(thumbnail.includes('labThumbnail'));
});

test('compile fingerprints ignore native Windows versus Slidev path separators', () => {
  const root = 'D:\\a\\slidock';
  const options = {
    data: { config: { presenter: true }, features: {} },
    roots: [win32.join(root, 'theme'), win32.join(root, 'slides', 'welcome')],
    clientRoot: win32.join(root, 'node_modules', '@slidev', 'client'),
  };
  const slidevOptions = {
    ...options,
    roots: options.roots.map((path) => path.replaceAll('\\', '/')),
    clientRoot: options.clientRoot.replaceAll('\\', '/'),
  };
  const fingerprint = (input) =>
    createHash('sha256')
      .update(stableJson(compileContract(input)))
      .digest('hex');
  assert.equal(fingerprint(options), fingerprint(slidevOptions));
  assert.notEqual(
    fingerprint(options),
    fingerprint({ ...options, roots: [win32.join(root, 'other-theme'), options.roots[1]] }),
  );
});

for (const version of ['52.15.2', '53.0.0']) {
  test(`Windows router patches compose with native and Vite module IDs (${version})`, () => {
    const clientRoot = win32.join('D:\\a\\slidock', 'node_modules', '@slidev', 'client');
    const source = 'const base = import.meta.env.BASE_URL; app.use(router)';
    const patch = (root, id) => {
      const code = patchStaticSources(source, id, root, version);
      return patchStaticRuntimeModule({ code, id, clientRoot: root });
    };
    const forwardRoot = clientRoot.replaceAll('\\', '/');
    const expected = patch(forwardRoot, posix.join(forwardRoot, 'setup/main.ts'));
    assert.match(expected, /installStaticRouter\(router\)/);
    assert.match(expected, /__labDeckBase/);
    assert.match(expected, /window\.__slidevLabNative/);
    for (const root of [clientRoot, forwardRoot]) {
      for (const id of [
        win32.join(clientRoot, 'setup/main.ts'),
        posix.join(forwardRoot, 'setup/main.ts'),
      ]) {
        assert.equal(patch(root, id), expected);
      }
    }
  });
}

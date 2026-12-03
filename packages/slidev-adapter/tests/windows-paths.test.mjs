import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import test from 'node:test';
import {
  patchNavControls,
  patchStaticRuntimeModule,
  patchThumbnailScale,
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

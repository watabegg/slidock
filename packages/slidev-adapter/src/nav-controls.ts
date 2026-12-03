import { normalizeModulePath } from './paths.js';
import { posix } from 'node:path';

const fullscreenButton = `<IconButton v-if="!isEmbedded" :title="isFullscreen ? 'Close fullscreen' : 'Enter fullscreen'" @click="toggleFullscreen">`;
const script = '<script setup lang="ts">';

export function patchNavControls({
  code,
  id,
  clientRoot,
  clientVersion,
  homeLink,
}: {
  code: string;
  id: string;
  clientRoot: string;
  clientVersion: string;
  homeLink: string;
}): string | undefined {
  id = normalizeModulePath(id);
  if (id !== posix.join(normalizeModulePath(clientRoot), 'internals/NavControls.vue')) return;
  if (code.split(fullscreenButton).length !== 2 || code.split(script).length !== 2)
    throw new Error(`Slidev ${clientVersion} NavControls signature changed: ${id}`);
  return code
    .replace(
      script,
      () =>
        `${script}\nimport SlidockHomeLink from ${JSON.stringify(normalizeModulePath(homeLink))};`,
    )
    .replace(
      fullscreenButton,
      () => `<SlidockHomeLink v-if="!isEmbedded && !isPresenter" />\n      ${fullscreenButton}`,
    );
}

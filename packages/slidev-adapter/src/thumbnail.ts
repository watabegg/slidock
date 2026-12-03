import { normalizeModulePath } from './paths.js';
import { posix } from 'node:path';

const scaleSignature =
  'return Math.min(width.value / slideWidth.value, height.value / slideHeight.value)';

/** Keep integer canvas rounding from exposing the container in thumbnail captures. */
export function patchThumbnailScale({
  code,
  id,
  clientRoot,
}: {
  code: string;
  id: string;
  clientRoot: string;
}): string | undefined {
  id = normalizeModulePath(id);
  if (id !== posix.join(normalizeModulePath(clientRoot), 'internals/SlideContainer.vue')) return;
  if (code.split(scaleSignature).length !== 2)
    throw new Error(`Slidev thumbnail scale signature changed: ${id}`);
  return code.replace(
    scaleSignature,
    `const contain = Math.min(width.value / slideWidth.value, height.value / slideHeight.value)
  if (props.isMain && new URLSearchParams(location.search).get('labThumbnail') === 'true') {
    const cover = Math.max(width.value / slideWidth.value, height.value / slideHeight.value)
    // Slidev rounds canvas height to an integer. Cover only when the crop on
    // each axis is at most one canvas pixel; preserve genuine letterboxing.
    const fit = cover > 0 && slideWidth.value - width.value / cover <= 1
      && slideHeight.value - height.value / cover <= 1 ? Math.max : Math.min
    // Keep transformed clipping edges outside the first/last device pixels,
    // including the fitted axis of a genuinely letterboxed slide.
    return fit((width.value + 2 / devicePixelRatio) / slideWidth.value,
      (height.value + 2 / devicePixelRatio) / slideHeight.value)
  }
  return contain`,
  );
}

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { resolveRuntime } from '../dist/runtime.js';
import { patchThumbnailScale } from '../dist/static-runtime.js';

for (const root of ['.', 'examples/slidev52']) {
  test(`thumbnail scale removes rounding gaps and preserves different aspects (${root})`, async () => {
    const runtime = await resolveRuntime(resolve(root));
    const id = join(runtime.clientRoot, 'internals/SlideContainer.vue');
    const code = await readFile(id, 'utf8');
    const patched = patchThumbnailScale({ code, id, clientRoot: runtime.clientRoot });
    const body = patched.match(/const scale = computed\(\(\) => \{([\s\S]*?)\n\}\)/)[1];
    const compute = new Function(
      'width',
      'height',
      'slideWidth',
      'slideHeight',
      'props',
      'location',
      'slideScale',
      'isPrintMode',
      'devicePixelRatio',
      body,
    );
    const scale = (w, h, cw, ch, search = '?labThumbnail=true', isMain = true, dpr = 1) =>
      compute(
        { value: w },
        { value: h },
        { value: cw },
        { value: ch },
        { isMain },
        { search },
        { value: 0 },
        { value: false },
        dpr,
      );
    for (const [w, h] of [
      [1200, 675],
      [1280, 720],
      [1920, 1080],
    ]) {
      for (const dpr of [0.5, 1, 2])
        assert.equal(
          scale(w, h, 980, 552, '?labThumbnail=true', true, dpr),
          Math.max((w + 2 / dpr) / 980, (h + 2 / dpr) / 552),
        );
      assert.equal(scale(w, h, 980, 552, ''), h / 552);
      assert.equal(scale(w, h, 980, 552, '?labThumbnail=false'), h / 552);
      assert.equal(scale(w, h, 980, 552, '?labThumbnail=true', false), h / 552);
      assert.equal(scale(w, h, 980, 735), (h + 2) / 735);
    }
    assert.equal(scale(675, 1200, 552, 980), Math.max(677 / 552, 1202 / 980));
    assert.equal(
      patchThumbnailScale({ code, id: id + '?vue', clientRoot: runtime.clientRoot }),
      undefined,
    );
    assert.throws(
      () => patchThumbnailScale({ code: '', id, clientRoot: runtime.clientRoot }),
      /thumbnail scale signature changed/,
    );
  });
}

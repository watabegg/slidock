import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parse } from '@vue/compiler-sfc';
import { resolveRuntime } from '@slidock/slidev-adapter/runtime';
import { patchNavControls } from '@slidock/slidev-adapter/static-runtime';

for (const directory of ['../../..', '../../../examples/slidev52']) {
  const dependencyRoot = fileURLToPath(new URL(directory, import.meta.url));
  const { clientRoot, clientVersion } = await resolveRuntime(dependencyRoot);
  const id = join(clientRoot, 'internals/NavControls.vue');
  const code = await readFile(id, 'utf8');
  const homeLink = '/tmp/project/Slide Home Link.vue';
  test(`Slidev ${clientVersion} gets the home link as the first operation`, () => {
    const result = patchNavControls({ code, id, clientRoot, clientVersion, homeLink });
    const { descriptor, errors } = parse(result);
    assert.deepEqual(errors, []);
    assert.match(
      descriptor.scriptSetup.content,
      /^\s*import SlidockHomeLink from "\/tmp\/project\/Slide Home Link\.vue"/u,
    );
    assert.match(
      descriptor.template.content,
      /<div\s+class="flex flex-wrap-reverse[^>]*>\s*<SlidockHomeLink v-if="!isEmbedded && !isPresenter" \/>\s*<IconButton/u,
    );
    assert.equal(
      patchNavControls({ code, id: id + '?vue', clientRoot, clientVersion, homeLink }),
      undefined,
    );
    assert.equal(
      patchNavControls({ code, id: '/tmp/NavControls.vue', clientRoot, clientVersion, homeLink }),
      undefined,
    );
  });

  test(`Slidev ${clientVersion} rejects missing and duplicate operation signatures`, () => {
    for (const source of [
      code.replace('Enter fullscreen', 'Full screen'),
      code + code.slice(code.indexOf('<template>')),
    ]) {
      assert.throws(
        () => patchNavControls({ code: source, id, clientRoot, clientVersion, homeLink }),
        {
          message: `Slidev ${clientVersion} NavControls signature changed: ${id.replaceAll('\\', '/')}`,
        },
      );
    }
  });
}

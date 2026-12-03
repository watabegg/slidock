import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import test from 'node:test';
import {
  createFrontendEntryPlugin,
  frontendEntryResolvedId,
} from '../dist/node/internal/frontend-entry.mjs';

test('generated frontend imports use Vite paths with Windows entry and stylesheet paths', () => {
  const frontendRoot = win32.join('D:\\a\\slidock', 'frontend');
  for (const name of ['index.vue', 'home.ts']) {
    const frontendEntry = win32.join(frontendRoot, name);
    const plugin = createFrontendEntryPlugin(() => ({ frontendEntry, frontendRoot }));
    const code = plugin.load(frontendEntryResolvedId);
    assert.ok(code.includes(JSON.stringify(frontendEntry.replaceAll('\\', '/'))));
    assert.ok(!code.includes('\\'));
    if (name.endsWith('.vue')) {
      assert.ok(code.includes('D:/a/slidock/frontend/style.css'));
      assert.ok(code.includes('D:/a/slidock/frontend/site.css'));
    }
  }
});

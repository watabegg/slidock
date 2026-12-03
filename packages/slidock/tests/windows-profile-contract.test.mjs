import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path, { win32 } from 'node:path';
import test from 'node:test';
import { compileContract, stableJson } from '../dist/node/internal/profile-contract.mjs';

test('Windows native paths and Slidev roots give plain decks the same compatibility fingerprint', (t) => {
  const project = 'D:\\a\\slidock';
  const files = new Set([win32.join(project, 'package.json')]);
  // Use the real win32 algorithms with a small filesystem snapshot, even on Linux.
  // This file runs in its own Node test process; restore the ESM bindings as well.
  t.mock.method(path, 'resolve', win32.resolve);
  t.mock.method(path, 'join', win32.join);
  t.mock.method(path, 'dirname', win32.dirname);
  t.mock.method(fs, 'existsSync', (name) => files.has(win32.normalize(name)));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const options = (deck, packageRoot = project) => {
    const userRoot = win32.join(packageRoot, 'slides', deck);
    return {
      userRoot: userRoot.replaceAll('\\', '/'),
      data: { config: { presenter: true }, features: {} },
      roots: ['D:/themes/default', userRoot.replaceAll('\\', '/')],
      clientRoot: 'C:/dependencies/node_modules/@slidev/client',
    };
  };
  const fingerprint = (input) =>
    createHash('sha256')
      .update(stableJson(compileContract(input)))
      .digest('hex');
  const first = options('welcome');
  const second = options('topic/deep');
  assert.equal(fingerprint(first), fingerprint(second));
  assert.equal(compileContract(first).roots[1], '<deck-root@D:/a/slidock>');
  assert.equal(
    fingerprint(first),
    fingerprint({ ...first, userRoot: win32.normalize(first.userRoot) }),
  );

  files.add(win32.join(project, 'slides/welcome/style.css'));
  assert.notEqual(fingerprint(first), fingerprint(second));
  files.delete(win32.join(project, 'slides/welcome/style.css'));
  assert.notEqual(
    fingerprint(first),
    fingerprint({ ...second, roots: ['D:/themes/other', second.userRoot] }),
  );
  const otherProject = 'D:\\a\\other-project';
  files.add(win32.join(otherProject, 'package.json'));
  assert.notEqual(fingerprint(first), fingerprint(options('welcome', otherProject)));
  assert.notEqual(
    fingerprint(first),
    fingerprint({ ...second, data: { ...second.data, config: { presenter: false } } }),
  );
});

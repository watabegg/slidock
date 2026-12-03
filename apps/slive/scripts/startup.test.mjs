import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { transform } from 'esbuild';

test('startup passes the site URL to the host and shows validation errors before retry', async () => {
  const html = await readFile(new URL('../src/startup.html', import.meta.url), 'utf8');
  assert.match(html, /placeholder="https:\/\/example.com\/slides\/"/);
  const script = await readFile(new URL('../src/startup.ts', import.meta.url), 'utf8');
  const error =
    'サイトのベースパスが入力した URL と一致しません。公開先とビルド設定を確認してください';
  const form = {};
  const input = { value: 'https://example.com/other/', focus() {} };
  const button = {};
  const status = {};
  const calls = [];
  const elements = { 'connect-form': form, 'site-url': input, connect: button, message: status };
  const { code } = await transform(script, { loader: 'ts' });
  vm.runInNewContext(code, {
    document: { getElementById: (id) => elements[id] },
    window: {
      __TAURI__: {
        core: {
          invoke: async (command, { url }) => {
            calls.push([command, url]);
            if (calls.length === 1) throw error;
          },
        },
      },
    },
  });
  const event = { preventDefault() {} };
  await form.onsubmit(event);
  assert.equal(status.textContent, error);
  assert.equal(input.readOnly, false);
  assert.equal(button.disabled, false);
  input.value = 'https://example.com/slides';
  await form.onsubmit(event);
  assert.deepEqual(calls, [
    ['setup_connect', 'https://example.com/other/'],
    ['setup_connect', 'https://example.com/slides'],
  ]);
  assert.equal(status.textContent, 'Slive を開いています…');
  assert.equal(button.disabled, true);
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { deckDocumentCsp, deckDocumentCspFromRuntimeHtml } from '../dist/csp.js';
import { COMPILER_CONTRACT_VERSION, createHubServer, publishDeck } from '../dist/index.js';
import { compileResult, memoryOptions } from './support.mjs';

test('the compiler rejects a deck before writing it even with a v1 cache hit', async () => {
  const { options, calls, current } = memoryOptions();
  const id = 'deck';
  const previous = await publishDeck(options, id, { markdown: '# Previous' }, compileResult);
  const markdown = '# First\n\n---\n\n# Second\n\n<div OnClick="fixture">Fixture</div>';
  const revision = createHash('sha256')
    .update(JSON.stringify([options.profile.digest, 'native-click-metadata-v1', markdown, {}]))
    .digest('hex');
  await options.artifacts.put(
    `releases/${id}/${revision}/manifest.json`,
    JSON.stringify({ ...previous.manifest, revision }),
  );
  calls.length = 0;
  const response = await createHubServer(options).fetch(
    new Request(`http://localhost/api/decks/${id}`, {
      method: 'POST',
      body: JSON.stringify({ markdown }),
    }),
  );
  assert.equal(COMPILER_CONTRACT_VERSION, 'native-click-metadata-v2');
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: 'Slide 2 contains an unsupported onclick attribute',
    phase: 'compiler',
  });
  assert.deepEqual(calls, []);
  assert.equal(current.get(id).revision, previous.manifest.revision);
});

test('CSP hashes the original runtime scripts with browser line endings', async () => {
  const first = "\r\n window.bootstrap = '日本語 &lt; {{';\r\n";
  const second = "window.bootstrap = 'previous runtime';";
  const html = (script) =>
    [
      '<!doctype html><html><head>',
      '<!-- <script>ignored comment</script> -->',
      '<style>.sample::before { content: "<script>ignored style</script>" }</style>',
      '<script SRC="/main.js">ignored external fallback</script>',
      '<template><script>ignored template</script></template>',
      `<script data-src=">">${script}</script>`,
      '</head><body></body></html>',
    ].join('');
  const expected = (script) => {
    const hash = createHash('sha256').update(script.replace(/\r\n?/g, '\n')).digest('base64');
    return `script-src 'self' 'sha256-${hash}'; script-src-attr 'none'; object-src 'none'; base-uri 'self'`;
  };
  assert.equal(await deckDocumentCspFromRuntimeHtml(html(first)), expected(first));
  assert.equal(await deckDocumentCspFromRuntimeHtml(html(second)), expected(second));
  assert.equal(
    await deckDocumentCspFromRuntimeHtml('<body><script src="/main.js"></script></body>'),
    deckDocumentCsp([]),
  );
});

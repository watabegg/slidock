import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { injectSlideNavigationConfig } from '../src/node/internal/slide-navigation-config.mjs';

const bundled = await build({
  entryPoints: [
    fileURLToPath(new URL('../src/frontend/slide-navigation-config.ts', import.meta.url)),
  ],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'navigation',
  platform: 'browser',
});

function read({ query = '', embedded = false, config, base = '/docs/' } = {}) {
  const window = { location: { search: query } };
  window.parent = embedded ? {} : window;
  const document = {
    getElementById: (id) =>
      id === 'slidock-slide-navigation' && config ? { textContent: config } : null,
    querySelector: (selector) =>
      selector === 'meta[name="slidock-base"]' ? { getAttribute: () => base } : null,
  };
  return vm.runInNewContext(
    bundled.outputFiles[0].text + '\nJSON.stringify(navigation.readSlideNavigation())',
    {
      document,
      window,
      URLSearchParams,
    },
  );
}

test('Slidev navigation options are inert JSON and preserve custom labels and links', () => {
  const options = {
    homeHref: '/slides/?display=$&',
    homeLabel: '</script><script>ignored</script>',
  };
  const html = injectSlideNavigationConfig('<html><head></HEAD ><body></body>', options);
  assert.match(html, /<head><script type="application\/json" id="slidock-slide-navigation">/u);
  const json = html.match(/id="slidock-slide-navigation">([^<]*)<\/script>/u)[1];
  assert.deepEqual(JSON.parse(json), options);
  assert.deepEqual(JSON.parse(read({ config: json })), {
    href: options.homeHref,
    label: options.homeLabel,
  });
});

test('Slidev navigation uses the site base and hides in non-interactive contexts', () => {
  assert.deepEqual(JSON.parse(read()), { href: '/docs/', label: null });
  assert.deepEqual(JSON.parse(read({ config: 'invalid JSON' })), { href: '/docs/', label: null });
  assert.equal(JSON.parse(read({ embedded: true })), null);
  assert.equal(JSON.parse(read({ config: '{"enabled":false}' })), null);
  for (const query of [
    '?embedded',
    '?labThumbnail=true',
    '?nativePreview=0',
    '?nativeProtocol=1',
  ]) {
    assert.equal(JSON.parse(read({ query })), null, query);
  }
});

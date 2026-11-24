// Renders the Slive UI from mock view models and saves screenshots (UI lane tool).
//
//   node apps/slive/scripts/ui-fixture.mjs [--out <dir>] [--only <case,...>] [--size 1180x820,800x600]
//                                          [--theme light,dark]
//
// Writes <out>/<case>-<width>x<height>-<theme>.png and <out>/report.json. The report lists the
// width of the title bar's drag space (it must stay at 80px or more) for each shot.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright-chromium';

const stageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = resolve(stageRoot, 'scripts/ui-fixtures');
const { values } = parseArgs({
  options: {
    out: { type: 'string', default: resolve(stageRoot, '../../artifacts/ui-impl/slive') },
    only: { type: 'string' },
    size: { type: 'string', default: '1180x820,800x600' },
    theme: { type: 'string', default: 'light,dark' },
  },
});
const out = resolve(values.out);
const page = resolve(out, 'page');
mkdirSync(page, { recursive: true });

buildSync({
  entryPoints: [resolve(fixtures, 'harness.ts')],
  outfile: resolve(page, 'harness.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
});
const html = readFileSync(resolve(stageRoot, 'src/index.html'), 'utf8').replace(
  /<script src="frame-controller\.js"><\/script>\s*<script src="app\.js"><\/script>/,
  '<script src="harness.js"></script>',
);
if (!html.includes('harness.js'))
  throw new Error('index.html script tags changed; update ui-fixture.mjs');
writeFileSync(resolve(page, 'index.html'), html);
for (const name of ['style.css', 'slive.svg'])
  copyFileSync(resolve(stageRoot, 'src', name), resolve(page, name));

const base = JSON.parse(readFileSync(resolve(fixtures, 'base.json'), 'utf8'));
const cases = JSON.parse(readFileSync(resolve(fixtures, 'cases.json'), 'utf8'));
const only = values.only ? new Set(values.only.split(',')) : null;
const sizes = values.size.split(',').map((size) => size.split('x').map(Number));
const themes = values.theme.split(',');

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
function merge(target, patch) {
  if (!isObject(target) || !isObject(patch)) return structuredClone(patch);
  const result = structuredClone(target);
  for (const [key, value] of Object.entries(patch)) result[key] = merge(result[key], value);
  return result;
}

const browser = await chromium.launch();
const report = [];
let failures = 0;
try {
  for (const item of cases) {
    if (only && !only.has(item.name)) continue;
    for (const [width, height] of sizes) {
      for (const theme of themes) {
        const context = await browser.newContext({ viewport: { width, height } });
        const tab = await context.newPage();
        const errors = [];
        tab.on('pageerror', (error) => errors.push(String(error)));
        const fixture = {
          theme,
          presenter: merge(base.presenter, item.presenter ?? {}),
          library: merge(base.library, item.library ?? {}),
          time: base.time,
          open: item.open,
        };
        await tab.addInitScript((value) => {
          window.__fixture = value;
        }, fixture);
        await tab.goto(pathToFileURL(resolve(page, 'index.html')).href);
        await tab.waitForFunction(() => window.__fixtureReady === true);
        await tab.evaluate(() => document.fonts.ready);
        if (item.hover) await tab.hover(item.hover);
        await tab.waitForTimeout(150);
        const metrics = await tab.evaluate(() => {
          const space = document.querySelector('.titlebar-space').getBoundingClientRect();
          const viewer = document.getElementById('viewer').getBoundingClientRect();
          const rail = document.getElementById('rail').getBoundingClientRect();
          const overflow = document.documentElement.scrollWidth > window.innerWidth;
          return {
            dragSpace: Math.round(space.width),
            viewer: [Math.round(viewer.width), Math.round(viewer.height)],
            rail: Math.round(rail.width),
            horizontalOverflow: overflow,
          };
        });
        const file = `${item.name}-${width}x${height}-${theme}.png`;
        await tab.screenshot({ path: resolve(out, file) });
        const ok = errors.length === 0 && metrics.dragSpace >= 80 && !metrics.horizontalOverflow;
        if (!ok) failures++;
        report.push({ case: item.name, width, height, theme, file, ...metrics, errors, ok });
        console.log(
          `${ok ? 'ok  ' : 'FAIL'} ${file} drag=${metrics.dragSpace}px viewer=${metrics.viewer.join('x')} rail=${metrics.rail}${errors.length ? ` errors=${errors.join(' | ')}` : ''}`,
        );
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
}
writeFileSync(resolve(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`${report.length} shots, ${failures} failing. ${out}`);
process.exitCode = failures ? 1 : 0;

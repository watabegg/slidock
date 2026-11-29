// Renders the Slive UI from mock view models and saves screenshots (UI lane tool).
//
//   node apps/slive/scripts/ui-fixture.mjs [--out <dir>] [--only <case,...>] [--size 1180x820,800x600]
//                                          [--theme light,dark]
//
// Writes <out>/<case>-<width>x<height>-<theme>.png and <out>/report.json. Each shot fails when
// the title bar's drag space is under 80px, the page scrolls sideways, the window controls leave
// the window, or a resize band does not get the pointer at its edge. With an open popover it
// also fails when the popover reaches below the slide frame, when Tab cannot reach the end
// button, or when an outside click does not return focus to the chip. With the settings dialog
// open it fails when the dialog leaves the window or scrolls, or the resync checkbox or status
// line does not match the case. A case's `expect` lists the visible alert rows and their buttons,
// whether the slide frame is hidden, and whether the forwarding toggle is disabled.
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
          audience: item.audience,
          settings: item.settings,
          frameState: item.frameState,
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
          const close = document.querySelector('.window-close').getBoundingClientRect();
          const chip = document.getElementById('slideshow-chip').getBoundingClientRect();
          // Resize bands: the element under each window edge must be that band.
          const w = window.innerWidth;
          const h = window.innerHeight;
          const band = document.querySelector('[data-resize-edge]');
          // A modal dialog sits in the top layer and takes the pointer on purpose.
          const bandsActive =
            !document.querySelector('dialog:modal') &&
            getComputedStyle(band).display !== 'none' &&
            getComputedStyle(band).pointerEvents !== 'none';
          const points = {
            North: [w / 2, 2],
            South: [w / 2, h - 2],
            East: [w - 2, h / 2],
            West: [2, h / 2],
            NorthEast: [w - 2, 2],
            NorthWest: [2, 2],
            SouthEast: [w - 2, h - 2],
            SouthWest: [2, h - 2],
          };
          const resizeMisses = bandsActive
            ? Object.entries(points)
                .filter(
                  ([edge, [x, y]]) => document.elementFromPoint(x, y)?.dataset?.resizeEdge !== edge,
                )
                .map(([edge, [x, y]]) => {
                  const hit = document.elementFromPoint(x, y);
                  return `${edge}->${hit?.id || hit?.className || hit?.tagName}`;
                })
            : null;
          const controls = document.getElementById('controls');
          const footerOverflow =
            controls.offsetParent !== null && controls.scrollWidth > controls.clientWidth;
          const dot = document.getElementById('forward-cursor');
          const dotRect = dot.hidden ? null : dot.getBoundingClientRect();
          const dialog = document.getElementById('settings-dialog');
          const dialogRect = dialog.open ? dialog.getBoundingClientRect() : null;
          const resync = document.getElementById('resync-on-resume');
          const alerts = [...document.querySelectorAll('#app-alerts .app-alert')]
            .filter((row) => !row.hidden)
            .map((row) => row.id);
          const alertButtons = [...document.querySelectorAll('#app-alerts button')]
            .filter((button) => button.offsetParent !== null)
            .map((button) => button.dataset.action);
          const deckOpacity = getComputedStyle(document.getElementById('deck')).opacity;
          const popover = document.getElementById('slideshow-popover');
          const library = document.body.classList.contains('library-open');
          const popoverRect = popover.hidden ? null : popover.getBoundingClientRect();
          const popoverLimit = library ? h : viewer.bottom;
          return {
            dragSpace: Math.round(space.width),
            viewer: [Math.round(viewer.width), Math.round(viewer.height)],
            rail: Math.round(rail.width),
            horizontalOverflow: overflow,
            closeRight: Math.round(close.right * 100) / 100,
            chipWidth: Math.round(chip.width * 100) / 100,
            resizeMisses,
            popoverBottom: popoverRect && Math.round(popoverRect.bottom * 100) / 100,
            popoverLimit: popoverRect && Math.round(popoverLimit * 100) / 100,
            footerOverflow,
            alerts,
            alertButtons,
            deckOpacity,
            forwardDisabled: document.getElementById('forward-toggle').disabled,
            dialogFits:
              dialogRect &&
              dialogRect.top >= 0 &&
              dialogRect.bottom <= h &&
              dialog.scrollHeight <= dialog.clientHeight,
            resyncChecked: dialogRect && resync.checked,
            settingsStatus: dialogRect && document.getElementById('settings-status').textContent,
            cursor: dotRect && [
              Math.round((dotRect.left + dotRect.width / 2) * 10) / 10,
              Math.round((dotRect.top + dotRect.height / 2) * 10) / 10,
            ],
          };
        });
        const file = `${item.name}-${width}x${height}-${theme}.png`;
        await tab.screenshot({ path: resolve(out, file) });
        const problems = [];
        // The slideshow window has no title bar or resize bands.
        if (!item.audience && metrics.dragSpace < 80) problems.push('drag space');
        if (metrics.horizontalOverflow) problems.push('horizontal overflow');
        if (metrics.closeRight > width) problems.push('close button outside the window');
        if (metrics.footerOverflow) problems.push('footer overflow');
        if (item.expect?.alerts && metrics.alerts.join() !== item.expect.alerts.join())
          problems.push(`alerts ${metrics.alerts.join() || 'none'}`);
        if (item.expect?.buttons && metrics.alertButtons.join() !== item.expect.buttons.join())
          problems.push(`alert buttons ${metrics.alertButtons.join() || 'none'}`);
        if (item.expect?.deckHidden !== undefined) {
          if ((metrics.deckOpacity === '0') !== item.expect.deckHidden)
            problems.push(`deck opacity ${metrics.deckOpacity}`);
        }
        if (
          item.expect?.forwardDisabled !== undefined &&
          metrics.forwardDisabled !== item.expect.forwardDisabled
        )
          problems.push(`forward disabled ${metrics.forwardDisabled}`);
        if (item.audience?.cursor) {
          const expected = item.audience.cursor.map(
            (value, index) => value * [width, height][index],
          );
          if (
            !metrics.cursor ||
            metrics.cursor.some((value, i) => Math.abs(value - expected[i]) > 1)
          )
            problems.push(`cursor at ${metrics.cursor} instead of ${expected}`);
        }
        if (!item.audience && metrics.resizeMisses?.length)
          problems.push(`resize ${metrics.resizeMisses.join(',')}`);
        if (metrics.popoverBottom !== null && metrics.popoverBottom > metrics.popoverLimit + 0.5)
          problems.push('popover below the slide frame');
        if (item.settings) {
          if (!metrics.dialogFits) problems.push('settings dialog does not fit');
          if (metrics.resyncChecked !== item.settings.resyncOnResume)
            problems.push(`resync checked ${metrics.resyncChecked}`);
          const status = item.settings.saveFails ? '設定を保存できませんでした' : '';
          if (metrics.settingsStatus !== status)
            problems.push(`settings status "${metrics.settingsStatus}"`);
        }
        if (item.open === 'popover') {
          // Tab must reach the end button (when shown) inside the scrolling popover.
          const endShown = await tab.evaluate(() => {
            const end = document.getElementById('slideshow-end');
            return !document.getElementById('slideshow-end-row').hidden && !end.disabled;
          });
          if (endShown) {
            let reached = false;
            for (let step = 0; step < 12 && !reached; step++) {
              await tab.keyboard.press('Tab');
              reached = await tab.evaluate(() => document.activeElement?.id === 'slideshow-end');
            }
            const visible = await tab.evaluate(() => {
              const end = document.getElementById('slideshow-end').getBoundingClientRect();
              const box = document.getElementById('slideshow-popover').getBoundingClientRect();
              return end.top >= box.top - 0.5 && end.bottom <= box.bottom + 0.5;
            });
            metrics.endReachable = reached && visible;
            if (!metrics.endReachable) problems.push('end button not reachable by Tab');
          }
          // An outside click on a non-focusable area closes the popover and refocuses the chip.
          await tab.evaluate(() =>
            document.getElementById('slideshow-popover').querySelector('select')?.focus(),
          );
          const outside = await tab.evaluate(() => {
            const box = document.getElementById('notes-panel').getBoundingClientRect();
            return document.body.classList.contains('library-open')
              ? [20, window.innerHeight - 20]
              : [box.left + box.width / 2, box.bottom - 20];
          });
          await tab.mouse.click(outside[0], outside[1]);
          await tab.waitForTimeout(50);
          metrics.outsideClickFocus = await tab.evaluate(() =>
            document.getElementById('slideshow-popover').hidden
              ? document.activeElement?.id
              : 'open',
          );
          if (metrics.outsideClickFocus !== 'slideshow-chip')
            problems.push(`outside click focus ${metrics.outsideClickFocus}`);
        }
        const ok = errors.length === 0 && problems.length === 0;
        if (!ok) failures++;
        report.push({
          case: item.name,
          width,
          height,
          theme,
          file,
          ...metrics,
          problems,
          errors,
          ok,
        });
        console.log(
          `${ok ? 'ok  ' : 'FAIL'} ${file} drag=${metrics.dragSpace}px viewer=${metrics.viewer.join('x')} rail=${metrics.rail} chip=${metrics.chipWidth} close=${metrics.closeRight}${problems.length ? ` problems=${problems.join(' | ')}` : ''}${errors.length ? ` errors=${errors.join(' | ')}` : ''}`,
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

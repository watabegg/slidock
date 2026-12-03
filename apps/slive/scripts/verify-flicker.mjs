#!/usr/bin/env node
import { chromium } from 'playwright-chromium';
import { buildNativeUi } from './build-ui.mjs';
import { postQaCommand } from '../src/qa-command.ts';

// Chromium DOM experiment; the actual WebKit run remains a separate verify.py run.
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const qaEnabled = process.env.NATIVE_POC_QA !== undefined;
buildNativeUi();
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const stageRoot = path.join(repoRoot, 'apps/slive');
const configuredSite =
  process.argv[2] ||
  JSON.parse(await readFile(path.join(stageRoot, 'artifacts/local-config.json'), 'utf8'))
    .siteRoot ||
  path.join(stageRoot, 'artifacts/site');
const site = path.resolve(configuredSite);
const output = path.resolve(process.argv[3] || path.join(stageRoot, 'artifacts/flicker'));
const manifest = JSON.parse(await readFile(path.join(site, 'manifest.json'), 'utf8'));
const basePath = manifest.basePath ?? '/';
const isStatic = manifest.staticRoutes?.kind === 'directory-index';
const browser = await chromium.launch({
  channel: 'chromium',
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE,
});
const results = {
  site,
  environment: { browser: await browser.version() },
  runs: {},
};
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};
const mode = 'persistent';
console.log('Checking persistent frames');
const bridge = await readFile(path.join(stageRoot, 'dist/deck-bridge.js'), 'utf8');
let delayedDeck = null,
  failedDeck = null,
  failedModules = new Set();
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let content, file;
    if (failedModules.has(url.pathname.slice(basePath.length))) {
      res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('fixture missing module');
      return;
    }
    if (url.pathname.startsWith('/app/')) {
      file = path.join(stageRoot, 'dist', path.basename(url.pathname));
      content = await readFile(file);
    } else {
      if (!url.pathname.startsWith(basePath)) throw new Error('outside the fixture site');
      file = path.join(site, decodeURIComponent(url.pathname.slice(basePath.length)));
      if (isStatic && url.pathname.endsWith('/')) file = path.join(file, 'index.html');
      try {
        content = await readFile(file);
      } catch {
        if (isStatic) throw new Error('missing static fixture page');
        const deck = manifest.decks.find((d) =>
          url.pathname.startsWith(`/${d.id.split('/').map(encodeURIComponent).join('/')}/`),
        );
        file = deck ? path.join(site, deck.id, 'index.html') : path.join(site, 'index.html');
        try {
          content = await readFile(file);
        } catch {
          file = path.join(site, 'index.html');
          content = await readFile(file);
        }
      }
      if (
        path.extname(file) === '.html' &&
        delayedDeck &&
        url.pathname.startsWith(`${basePath}${delayedDeck}/`)
      )
        await new Promise((resolve) => setTimeout(resolve, 350));
      if (
        path.extname(file) === '.html' &&
        failedDeck &&
        url.pathname.startsWith(`${basePath}${failedDeck}/`)
      )
        content = '<head></head><body>fixture failed document</body>';
      if (!isStatic && path.extname(file) === '.html')
        content = content.toString().replace('<head>', `<head><script>${bridge}</script>`);
    }
    res.writeHead(200, {
      'content-type': mime[path.extname(file)] || 'application/octet-stream',
    });
    res.end(content);
  } catch (error) {
    res.writeHead(404);
    res.end(String(error));
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const context = await browser.newContext();
const page = await context.newPage();
page.on('pageerror', (error) => console.error(mode, error.message));
const navigations = [];
page.on('request', (request) => {
  if (request.isNavigationRequest() && request.frame() !== page.mainFrame())
    navigations.push(request.url());
});
const presenter = await context.newPage();
presenter.on('pageerror', (error) => console.error('presenter', error.message));
const decks = isStatic
  ? JSON.parse(await readFile(path.join(site, 'native-player.json'), 'utf8')).decks
  : manifest.decks.map((deck) => ({
      id: deck.id,
      entry: deck.entry,
      revision: deck.revision,
      clickTotals: [0, 2, 0],
      routing: { kind: 'legacy-history' },
    }));
let session = {
  deckId: decks[0].id,
  revision: decks[0].revision,
  page: 1,
  clickIndex: 0,
  sessionRevision: 0,
  blackout: false,
  timer: { elapsedMs: 0, startedAt: null },
};
let deckSwitch = { kind: 'idle', requestId: 0 };
let ready = new Set();
let switchTimeout;
const emit = (event, payload, destinations = [presenter, page]) =>
  Promise.all(
    destinations.map((destination) =>
      destination.evaluate(({ event, payload }) => window.__emitMockTauri?.(event, payload), {
        event,
        payload,
      }),
    ),
  );
const resizeCalls = [];
const slideshow = {
  revision: 1,
  phase: 'confirmed',
  request: { displayIndex: 0, displayName: 'Test display', fullscreen: false },
  actual: { visible: true, fullscreen: false, displayIndex: 0, displayName: 'Test display' },
  busy: null,
  error: null,
};

function endSwitch(next) {
  clearTimeout(switchTimeout);
  deckSwitch = next;
  return emit('deck-switch', deckSwitch);
}

async function mockInvoke(role, command, args) {
  switch (command) {
    case 'snapshot':
      return {
        decks,
        viewerOrigin: origin,
        viewerBasePath: basePath,
        playerSchemaVersion: isStatic ? 3 : 1,
        session,
        deckSwitch,
        notesMode: 'markdown',
        notesAvailable: true,
        sourceOrigin: null,
        sourceBasePath: null,
      };
    case 'settings_get':
      return {
        theme: 'light',
        connection: 'local',
        url: '',
        localAvailable: true,
        resyncOnResume: false,
      };
    case 'presenter_window_get':
      return { platform: 'linux', fullscreen: false, maximized: false, edgeResize: true };
    case 'presenter_window_start_resize':
      resizeCalls.push(args.edge);
      return;
    case 'slideshow_get':
      return slideshow;
    case 'displays':
      return [{ index: 0, name: 'Test display', width: 1200, height: 800, x: 0, y: 0, scale: 1 }];
    case 'catalog_page':
      return readFile(path.join(site, 'catalog.json'), 'utf8');
    case 'read_notes':
      return {
        ...args,
        revision: 'notes-rev',
        text: `Note for ${args.deckId} / ${args.page}`,
        sourceChanged: false,
      };
    case 'viewer_ready':
      return;
    case 'viewer_status':
      return emit('frame-status', { ...args.attempt, phase: args.phase, role }, [presenter]);
    case 'viewer_retry':
      return emit('frame-retry', args.attempt, [args.role === 'audience' ? page : presenter]);
    case 'viewer_reload':
      await emit('frame-reload', args, [page]);
      return true;
    case 'deck_switch_request': {
      if (role !== 'presenter') throw new Error('presenter command');
      const deck = decks.find(({ id }) => id === args.deckId);
      if (!deck) throw new Error('unknown deck');
      const requestId = deckSwitch.requestId + 1;
      const request = {
        kind: 'pending',
        requestId,
        deckId: deck.id,
        requiredRoles: ['presenter', 'audience'],
        candidate: {
          ...session,
          deckId: deck.id,
          revision: deck.revision,
          page: 1,
          clickIndex: 0,
          blackout: false,
          sessionRevision: session.sessionRevision + 1,
        },
      };
      deckSwitch = request;
      ready = new Set();
      clearTimeout(switchTimeout);
      switchTimeout = setTimeout(() => {
        if (deckSwitch === request)
          void endSwitch({
            kind: 'failed',
            requestId,
            deckId: deck.id,
            error: { code: 'deck_timeout' },
          });
      }, 15000);
      await emit('deck-switch', request);
      return request;
    }
    case 'deck_switch_report': {
      if (
        deckSwitch.kind !== 'pending' ||
        deckSwitch.requestId !== args.requestId ||
        ready.has(role)
      )
        return;
      if (args.outcome === 'failed') {
        await endSwitch({
          kind: 'failed',
          requestId: args.requestId,
          deckId: deckSwitch.deckId,
          error: { code: 'deck_load_failed' },
        });
        return;
      }
      ready.add(role);
      if (ready.size < 2) return;
      session = deckSwitch.candidate;
      const next = { kind: 'idle', requestId: deckSwitch.requestId };
      // Match the two host events, but let the listeners run independently.
      await Promise.all([emit('session', session), endSwitch(next)]);
      return;
    }
    case 'transition': {
      const action = args.input.action;
      if (action.kind === 'selectDeck') throw new Error('selectDeck requires preparation');
      if (deckSwitch.kind === 'pending') return session;
      if (action.kind === 'next') {
        const totals = decks.find((deck) => deck.id === session.deckId).clickTotals;
        if (session.clickIndex < totals[session.page - 1])
          session = { ...session, clickIndex: session.clickIndex + 1 };
        else if (session.page < totals.length)
          session = { ...session, page: session.page + 1, clickIndex: 0 };
      }
      if (action.kind === 'toggleBlackout') {
        session = { ...session, blackout: !session.blackout };
      }
      session = { ...session, sessionRevision: session.sessionRevision + 1 };
      await emit('session', session);
      return session;
    }
    default:
      throw new Error(`unexpected command ${command}`);
  }
}

for (const [view, role] of [
  [page, 'audience'],
  [presenter, 'presenter'],
]) {
  await view.exposeFunction('__invokeMockTauri', (command, args) =>
    mockInvoke(role, command, args),
  );
}
if (qaEnabled)
  await context.addInitScript({
    content: `if (window === top) window.__postQaCommand = ${postQaCommand};`,
  });
await context.addInitScript(() => {
  if (window !== window.top) return;
  const listeners = new Map();
  window.__emitMockTauri = (event, payload) => {
    for (const listener of listeners.get(event) ?? []) listener({ payload });
  };
  window.__TAURI__ = {
    core: { invoke: (command, args) => window.__invokeMockTauri(command, args) },
    event: {
      listen: async (event, listener) => {
        const handlers = listeners.get(event) ?? new Set();
        handlers.add(listener);
        listeners.set(event, handlers);
        return () => handlers.delete(listener);
      },
    },
  };
  window.__flickerSamples = [];
  const sample = () => {
    const frames = [...document.querySelectorAll('#viewer>iframe')];
    if (frames.length) {
      const active = document.getElementById('deck');
      let visible = false;
      try {
        visible = [...active.contentDocument.querySelectorAll('#slide-content .slidev-page')].some(
          (el) => {
            const style = active.contentWindow.getComputedStyle(el);
            return (
              style.display !== 'none' &&
              style.visibility !== 'hidden' &&
              Number(style.opacity) !== 0 &&
              !!el.textContent.trim() &&
              !el.textContent.includes('Loading slide...')
            );
          },
        );
      } catch {}
      window.__flickerSamples.push({
        at: performance.now(),
        blank: !visible,
        frames: frames.length,
      });
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
});
await Promise.all([
  page.goto(`${origin}/app/index.html?role=audience`),
  presenter.goto(`${origin}/app/index.html?role=presenter`),
]);
await presenter.waitForFunction(() => !!window.__nativePoc);
const beginDeckSwitch = async (id) => {
  const before = deckSwitch.requestId;
  await presenter.evaluate((deckId) => {
    void window.__nativePoc.action('selectDeck', deckId);
  }, id);
  await presenter.waitForFunction(
    async (previous) =>
      (await window.__nativePoc.invoke('snapshot')).deckSwitch.requestId > previous,
    before,
  );
};
const switchDeck = (id) =>
  presenter.evaluate((deckId) => window.__nativePoc.action('selectDeck', deckId), id);
const waitRendered = () =>
  page.waitForFunction(
    () => {
      const p = window.__nativePoc,
        s = p?.getState();
      if (!s) return false;
      return [...p.rendered.values()].some(
        (report) =>
          report.loaded &&
          report.deckId === s.deckId &&
          report.page === s.page &&
          report.clickIndex === s.clickIndex &&
          report.sessionRevision === s.sessionRevision,
      );
    },
    {},
    { timeout: 20000 },
  );
try {
  await waitRendered();
} catch (error) {
  console.error(
    await page.evaluate(() => ({
      state: window.__nativePoc?.getState(),
      rendered: [...(window.__nativePoc?.rendered || [])],
      status: document.getElementById('status')?.textContent,
      frames: [...document.querySelectorAll('iframe')].map((f) => ({
        src: f.src,
        text: f.contentDocument?.body?.textContent?.slice(0, 500),
      })),
    })),
  );
  throw error;
}
await page.evaluate(() => {
  window.__flickerSamples = [];
});
const initialNav = navigations.length;
const latencies = [];
for (let i = 0; i < 4; i++) {
  const start = Date.now();
  await page.evaluate(() => window.__nativePoc.action('next'));
  await waitRendered();
  latencies.push(Date.now() - start);
}
const sameDeck = await page.evaluate(() => ({
  samples: window.__flickerSamples,
  stats: window.__nativePoc.frames?.stats,
  state: window.__nativePoc.getState(),
}));
sameDeck.navigationRequests = navigations.length - initialNav;
sameDeck.readyLatenciesMs = latencies;
sameDeck.documentLoads = navigations.length;
sameDeck.blankDOMFrames = sameDeck.samples.filter((s) => s.blank).length;
sameDeck.sampledFrames = sameDeck.samples.length;
delete sameDeck.samples;
const beforeSwitch = navigations.length;
await page.evaluate(() => {
  window.__flickerSamples = [];
});
const start = Date.now();
await switchDeck('bbb/bbb1');
await waitRendered();
const switching = await page.evaluate(() => ({
  blankDOMFrames: window.__flickerSamples.filter((s) => s.blank).length,
  sampledFrames: window.__flickerSamples.length,
  frameCount: document.querySelectorAll('#viewer>iframe').length,
  stats: window.__nativePoc.frames?.stats,
}));
switching.readyLatencyMs = Date.now() - start;
switching.navigationRequests = navigations.length - beforeSwitch;
results.runs[mode] = { sameDeck, switching };
{
  const checks = [];
  const check = (name, pass) => {
    checks.push({ name, pass });
    if (!pass) throw new Error(name);
  };
  await page.reload();
  await waitRendered();
  await emit(
    'pointer-forward',
    {
      deckId: session.deckId,
      page: session.page,
      clickIndex: session.clickIndex,
      kind: 'move',
      u: 0.5,
      v: 0.5,
      w: 980,
      h: 552,
      button: -1,
      buttons: 0,
      mods: 0,
      epoch: 1,
      seq: 1,
    },
    [page],
  );
  check(
    'audience host reload restores forwarding while slideshow stays visible',
    await page.locator('#forward-cursor').isVisible(),
  );
  await presenter.waitForFunction(
    () => document.getElementById('slideshow-chip')?.dataset.phase === 'confirmed',
  );
  await presenter.evaluate(() => window.__nativePoc.action('toggleBlackout'));
  await page.waitForFunction(
    () => getComputedStyle(document.getElementById('blackout')).display !== 'none',
  );
  check(
    'blackout covers only the audience slide',
    await presenter.evaluate(
      () =>
        document.getElementById('viewer').dataset.blackout === 'true' &&
        !document.getElementById('blackout-badge').hidden &&
        getComputedStyle(document.getElementById('blackout')).display === 'none' &&
        !!document
          .getElementById('deck')
          .contentDocument.querySelector('#slide-content .slidev-page'),
    ),
  );
  await presenter.evaluate(() => window.__nativePoc.action('toggleBlackout'));
  await page.waitForFunction(
    () => getComputedStyle(document.getElementById('blackout')).display === 'none',
  );
  check(
    'presenter mount populates the static icons',
    await presenter.locator('#home-button svg').isVisible(),
  );
  const chip = presenter.locator('#slideshow-chip');
  const outputPanel = presenter.locator('#slideshow-popover');
  const beforeControls = session.sessionRevision;
  await emit(
    'slideshow-state',
    {
      ...slideshow,
      revision: 2,
      phase: 'checking',
      busy: 'apply',
    },
    [presenter],
  );
  await chip.click();
  check(
    'End stays available while the slideshow is checking',
    await presenter.locator('#slideshow-end').isEnabled(),
  );
  await chip.press('ArrowRight');
  check(
    'slideshow popover keeps presentation shortcuts inactive',
    (await outputPanel.isVisible()) && session.sessionRevision === beforeControls,
  );
  await emit(
    'slideshow-state',
    {
      ...slideshow,
      revision: 3,
      error: { code: 'display_failed' },
      failedOperation: 'apply',
    },
    [presenter],
  );
  check(
    'apply failure on a visible slideshow uses the display message',
    (await presenter.locator('#display-status').textContent()) ===
      'スライドショーの表示を変更できませんでした',
  );
  await emit(
    'slideshow-state',
    {
      ...slideshow,
      revision: 4,
      error: { code: 'display_failed' },
      failedOperation: 'end',
    },
    [presenter],
  );
  check(
    'end failure leaves the retry action available and names the operation',
    (await presenter.locator('#display-status').textContent()) ===
      'スライドショーを終了できませんでした' &&
      (await presenter.locator('#slideshow-end').isEnabled()),
  );
  await emit('slideshow-state', { ...slideshow, revision: 5 }, [presenter]);
  await chip.press('Escape');

  const splitter = presenter.locator('#stage-splitter');
  await splitter.press('Home');
  const splitterMin = await splitter.getAttribute('aria-valuenow');
  await splitter.press('ArrowDown');
  check(
    'splitter receives the arrow key without advancing the slide',
    (await splitter.getAttribute('aria-valuenow')) !== splitterMin &&
      session.sessionRevision === beforeControls,
  );
  await presenter.locator('#titlebar [data-open-settings]').click();
  await presenter.locator('#settings-dialog[open]').waitFor();
  const settingsClose = presenter.locator('#settings-close');
  await settingsClose.press('ArrowRight');
  check('settings dialog suppresses presentation keys', session.sessionRevision === beforeControls);
  await settingsClose.press('Escape');

  await presenter
    .locator('[data-resize-edge="SouthEast"]')
    .dispatchEvent('mousedown', { button: 0 });
  await presenter.evaluate(() => window.__nativePoc.invoke('presenter_window_get'));
  check(
    'presenter forwards the selected resize direction',
    resizeCalls.length === 1 && resizeCalls[0] === 'SouthEast',
  );

  delayedDeck = 'aaa/aaa2';
  const oldDeck = await page.evaluate(() => window.__nativePoc.frames.active.deckId);
  await beginDeckSwitch('aaa/aaa2');
  check(
    'old frame visible while B document delayed',
    await page.evaluate((oldDeck) => window.__nativePoc.frames.active.deckId === oldDeck, oldDeck),
  );
  const blockedRevision = await page.evaluate(() => window.__nativePoc.getState().sessionRevision);
  if (qaEnabled) {
    await page.evaluate(() => {
      const { frame, token } = window.__nativePoc.frames.active;
      window.__postQaCommand(frame, token, location.origin, { nativeTestKey: 'Enter' });
    });
  } else {
    await page.frameLocator('#deck').locator('body').press('Enter');
  }
  await page.waitForTimeout(80);
  check(
    'old-deck keyboard cannot mutate pending deck',
    await page.evaluate(
      (r) => window.__nativePoc.getState().sessionRevision === r,
      blockedRevision,
    ),
  );
  await switchDeck('bbb/bbb1');
  await waitRendered();
  await page.waitForTimeout(400);
  check(
    'rapid A-B-A settles A despite delayed B',
    await page.evaluate(
      () =>
        window.__nativePoc.frames.active.deckId === 'bbb/bbb1' &&
        window.__nativePoc.getState().deckId === 'bbb/bbb1',
    ),
  );
  await page.evaluate(() => {
    const s = window.__nativePoc.frames.standby;
    s.frame.contentWindow.eval(
      `parent.postMessage(${JSON.stringify({ nativeFailure: { documentToken: s.token, mount: s.mount, message: 'stale fixture failure' } })},'*')`,
    );
  });
  await page.waitForTimeout(50);
  check(
    'cancelled standby failure cannot replace current status',
    await page.evaluate(
      () => !document.getElementById('status')?.textContent.includes('stale fixture failure'),
    ),
  );
  await beginDeckSwitch('aaa/aaa2');
  await switchDeck('bbb/bbb2');
  await waitRendered();
  await page.waitForTimeout(400);
  check(
    'rapid B-C settles latest C',
    await page.evaluate(
      () =>
        window.__nativePoc.frames.active.deckId === 'bbb/bbb2' &&
        document.querySelectorAll('#viewer>iframe').length === 2,
    ),
  );
  const rev = await page.evaluate(() => window.__nativePoc.getState().sessionRevision);
  await page.evaluate(() => {
    const p = window.__nativePoc;
    const standby = p.frames.standby;
    if (window.__postQaCommand && standby.token)
      window.__postQaCommand(standby.frame, standby.token, location.origin, {
        nativeTestKey: 'Enter',
      });
    p.frames.active.frame.contentWindow.eval(
      "parent.postMessage({nativeInput:'next',documentToken:'stale-token'},'*')",
    );
  });
  await page.waitForTimeout(80);
  check(
    'standby and stale-document input rejected',
    await page.evaluate((r) => window.__nativePoc.getState().sessionRevision === r, rev),
  );
  const ackCount = await page.evaluate(() => window.__nativePoc.frames.stats.acknowledgements);
  await page.evaluate(() => {
    const p = window.__nativePoc,
      s = p.frames.active;
    s.frame.contentWindow.eval(
      `parent.postMessage(${JSON.stringify({ nativeRendered: { deckId: s.deckId, page: 1, clickIndex: 0, loaded: true, documentToken: s.token, sessionRevision: 0 } })},'*')`,
    );
  });
  await page.waitForTimeout(80);
  check(
    'stale render acknowledgement rejected',
    await page.evaluate(
      (count) => window.__nativePoc.frames.stats.acknowledgements === count,
      ackCount,
    ),
  );
  // Force an actual unavailable document, then wait for the bounded failure.
  failedDeck = 'aaa/aaa1';
  delayedDeck = null;
  await switchDeck('aaa/aaa1');
  await presenter.waitForFunction(
    () =>
      ['deck_load_failed', 'deck_timeout'].includes(
        document.getElementById('status')?.dataset.errorCode,
      ) && !document.getElementById('status')?.hasAttribute('title'),
    {},
    { timeout: 18000 },
  );
  check(
    'failed new document keeps previous frame visible with error',
    await page.evaluate(
      () =>
        window.__nativePoc.frames.active.deckId === 'bbb/bbb2' &&
        !document.getElementById('deck').classList.contains('native-standby'),
    ),
  );
  failedDeck = null;
  await switchDeck('aaa/aaa1');
  await waitRendered();
  check(
    'restored document retries same failed deck successfully',
    await page.evaluate(() => window.__nativePoc.frames.active.deckId === 'aaa/aaa1'),
  );
  await switchDeck('bbb/bbb2');
  await waitRendered();
  const previousSession = await presenter.evaluate(() => window.__nativePoc.getState());
  failedModules = new Set(
    manifest.decks
      .find((d) => d.id === 'aaa/aaa2')
      .assets.filter((asset) => /\/md-[^/]+\.js$/.test(asset)),
  );
  await switchDeck('aaa/aaa2');
  await presenter.waitForFunction(
    () =>
      ['deck_load_failed', 'deck_timeout'].includes(
        document.getElementById('status')?.dataset.errorCode,
      ) && !document.getElementById('status')?.hasAttribute('title'),
    {},
    { timeout: 18000 },
  );
  check(
    'failed slide module cannot acknowledge or replace old frame',
    (await page.evaluate(() => window.__nativePoc.frames.active.deckId === 'bbb/bbb2')) &&
      (await presenter.evaluate((before) => {
        const actual = window.__nativePoc.getState();
        return (
          actual.deckId === before.deckId &&
          actual.page === before.page &&
          actual.sessionRevision === before.sessionRevision &&
          document.getElementById('notes-read').textContent.includes(before.deckId)
        );
      }, previousSession)),
  );
  await page.evaluate(() => {
    const p = window.__nativePoc,
      s = p.frames.active;
    for (const state of [
      { page: 2, clickIndex: 1, sessionRevision: 100 },
      { page: 3, clickIndex: 0, sessionRevision: 102 },
      { page: 1, clickIndex: 0, sessionRevision: 101 },
    ])
      s.frame.contentWindow.postMessage({ nativeState: { deckId: s.deckId, ...state } }, '*');
  });
  const newestPath = isStatic ? '/3/' : '/3';
  await page.waitForFunction(
    (expected) =>
      window.__nativePoc.frames.active.frame.contentWindow.__slidevLabNative.router.currentRoute
        .value.path === expected,
    newestPath,
  );
  await page.waitForTimeout(150);
  check(
    'out-of-order states settle newest revision',
    await page.evaluate(
      (expected) =>
        window.__nativePoc.frames.active.frame.contentWindow.__slidevLabNative.router.currentRoute
          .value.path === expected,
      newestPath,
    ),
  );
  results.runs[mode].raceChecks = checks;
}
await page.screenshot({
  path: await (async () => {
    await mkdir(output, { recursive: true });
    return path.join(output, `${mode}.png`);
  })(),
});
await context.close();
await new Promise((resolve) => server.close(resolve));
await browser.close();
await writeFile(path.join(output, 'result.json'), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify(results, null, 2));
if (
  results.runs.persistent.sameDeck.navigationRequests !== 0 ||
  results.runs.persistent.sameDeck.blankDOMFrames !== 0 ||
  results.runs.persistent.switching.blankDOMFrames !== 0 ||
  results.runs.persistent.switching.frameCount > 2
)
  process.exitCode = 1;

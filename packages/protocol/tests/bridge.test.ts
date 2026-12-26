import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../dist/deck-bridge.js', import.meta.url), 'utf8');

class FakeElement {
  constructor(selectors = []) {
    this.selectors = selectors;
    this.events = [];
  }
  closest(selector) {
    return this.selectors.includes(selector) ? this : null;
  }
  dispatchEvent(event) {
    this.events.push(event);
    return !this.preventPointerDown || event.type !== 'pointerdown';
  }
}
class FakeCanvas extends FakeElement {}
class FakeMouseEvent {
  constructor(type, init) {
    this.type = type;
    this.stopped = false;
    this.isTrusted = false;
    Object.assign(this, init);
  }
  stopImmediatePropagation() {
    this.stopped = true;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
}
class FakePointerEvent extends FakeMouseEvent {}
class FakeWheelEvent extends FakeMouseEvent {}

function createBridge({
  preview = false,
  beforeReplace,
  initialRoute,
  staticEntry,
  deckPath = '/deck',
  initialUrl = 'https://slides.test/deck/1?nativeProtocol=1&nativeParentOrigin=https://host.test&nativeMount=mount&revision=abc',
  load = async () => ({ default: {} }),
  standalone = false,
} = {}) {
  const messages = [];
  const listeners = new Map();
  const frames = [];
  let now = 0;
  let opacity = '0.000001';
  let domClick = 0;
  const replacements = [];
  let clickTargets = [];
  const slide = {
    dataset: { slidevNo: '1' },
    textContent: 'Slide one',
    getBoundingClientRect: () => ({ width: 980 }),
    querySelector: () => null,
    querySelectorAll: (selector) => (selector === '.slidev-vclick-target' ? clickTargets : []),
  };
  const location = new URL(initialUrl);
  if (preview) location.searchParams.set('nativePreview', 'true');
  let hit = null;
  const parent = { postMessage: (message) => messages.push(message) };
  const router = {
    currentRoute: { value: { path: '/', query: {}, hash: '' } },
    async isReady() {
      await initialRoute;
      router.currentRoute.value = {
        path: location.pathname.slice(deckPath.length),
        query: Object.fromEntries(location.searchParams),
        hash: location.hash,
      };
    },
    async replace({ path, query, hash }) {
      replacements.push({ path, query, hash });
      await beforeReplace?.(query);
      location.pathname = `${deckPath}${path}`;
      location.search = new URLSearchParams(query);
      if (hash !== undefined) location.hash = hash;
      slide.dataset.slidevNo = path.split('/')[1];
      router.currentRoute.value = { path, query, hash };
    },
  };
  const document = {
    readyState: 'complete',
    head: { append() {} },
    createElement: () => ({}),
    fonts: { ready: Promise.resolve() },
    querySelectorAll: () => [slide],
    querySelector: (id) =>
      id === '#slide-content'
        ? { getBoundingClientRect: () => ({ left: 0, top: 30, width: 960, height: 540 }) }
        : null,
    elementFromPoint: () => (typeof hit === 'function' ? hit(domClick) : hit),
  };
  const window = {
    __slidockStaticEntry: staticEntry,
    __slidevLabNative: {
      router,
      slides: staticEntry === undefined ? [{ load }] : [{ load }, { load }],
    },
    addEventListener: (name, callback) => {
      const callbacks = listeners.get(name) ?? [];
      callbacks.push(callback);
      listeners.set(name, callbacks);
    },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(source, {
    window,
    parent: standalone ? window : parent,
    Element: FakeElement,
    HTMLCanvasElement: FakeCanvas,
    Node: FakeElement,
    PointerEvent: FakePointerEvent,
    MouseEvent: FakeMouseEvent,
    KeyboardEvent: FakeMouseEvent,
    WheelEvent: FakeWheelEvent,
    location,
    document,
    console: { warn() {}, error() {} },
    URL,
    URLSearchParams,
    performance: { now: () => now },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity }),
    requestAnimationFrame: (callback) => frames.push(callback),
  });
  return {
    messages,
    replacements,
    location,
    currentClick: () => domClick,
    clickTargets(elements) {
      clickTargets = elements;
    },
    target(element) {
      hit = element;
    },
    event(event) {
      for (const listener of listeners.get(event.type) ?? []) {
        listener(event);
        if (event.stopped) break;
      }
      return event.stopped;
    },
    control(data, origin = 'https://host.test', isTrusted = true) {
      for (const listener of listeners.get('message') ?? [])
        listener({ source: parent, origin, data, isTrusted });
    },
    send(sessionRevision, clickIndex = 0) {
      this.control({ nativeState: { deckId: 'deck', page: 1, clickIndex, sessionRevision } });
    },
    async flush() {
      // Drain promise continuations without advancing the controlled animation frames.
      await new Promise((resolve) => setImmediate(resolve));
    },
    async frame(nextOpacity, elapsed = 16) {
      opacity = nextOpacity;
      now += elapsed;
      domClick = Number(router.currentRoute.value.query.clicks || 0);
      const pending = frames.splice(0);
      assert.ok(pending.length, 'bridge is waiting for a rendering frame');
      for (const callback of pending) callback(now);
      await this.flush();
    },
  };
}

test('bridge waits for Vue Router to read the initial mount and revision query', async () => {
  let release;
  const initialRoute = new Promise((resolve) => (release = resolve));
  const bridge = createBridge({ initialRoute });
  bridge.send(1, 1);
  await bridge.flush();
  assert.deepEqual(bridge.messages, []);
  assert.deepEqual(bridge.replacements, []);
  release();
  await bridge.flush();
  await bridge.frame('1');
  await bridge.frame('1');
  const [{ query }] = bridge.replacements;
  assert.equal(query.revision, 'abc');
  assert.equal(query.nativeMount, 'mount');
  assert.equal(query.clicks, '1');
});

const staticEntry = {
  version: 1,
  basePath: '/slides/',
  deckId: 'topic/deep',
  pageCount: 2,
  features: { presenter: true, print: false, browserExporter: false },
};
const nativeQuery = 'nativeProtocol=1&nativeParentOrigin=https://host.test&nativeMount=mount';
const staticOptions = {
  staticEntry,
  deckPath: '/slides/topic/deep',
  initialUrl: `https://slides.test/slides/topic/deep/1/?${nativeQuery}&clicks=0&probe=a%2Bb#anchor`,
};

test('static bridge waits for router readiness and reports loaded only after assets and frames', async () => {
  let releaseRouter;
  let releaseSlide;
  const initialRoute = new Promise((resolve) => (releaseRouter = resolve));
  const slideAsset = new Promise((resolve) => (releaseSlide = resolve));
  const bridge = createBridge({ ...staticOptions, initialRoute, load: () => slideAsset });
  const state = { deckId: 'topic/deep', page: 2, clickIndex: 2, sessionRevision: 1 };
  bridge.control({ nativeState: state });
  await bridge.flush();
  assert.deepEqual(bridge.messages, []);
  releaseRouter();
  await bridge.flush();
  assert.equal(bridge.messages.length, 1);
  assert.equal(bridge.messages[0].nativeBridgeReady.deckId, 'topic/deep');
  assert.equal(bridge.messages[0].nativeBridgeReady.mount, 'mount');
  assert.deepEqual(bridge.replacements, []);

  releaseSlide({ default: {} });
  await bridge.flush();
  await bridge.frame('1');
  assert.equal(bridge.messages.length, 1);
  await bridge.frame('1');
  const [{ path, query, hash }] = bridge.replacements;
  assert.equal(path, '/2/');
  assert.equal(query.clicks, '2');
  assert.equal(query.probe, 'a+b');
  assert.equal(query.nativeMount, 'mount');
  assert.equal(hash, '#anchor');
  const report = bridge.messages[1].nativeRendered;
  assert.equal(report.loaded, true);
  assert.equal(report.deckId, 'topic/deep');
  assert.equal(report.page, 2);
  assert.equal(report.clickIndex, 2);
  assert.equal(new URL(report.url).pathname, '/slides/topic/deep/2/');
  assert.equal(new URL(report.url).hash, '#anchor');
});

test('static bridge rejects malformed context and never falls back to a pathname id', async () => {
  for (const context of [
    null,
    { ...staticEntry, version: 2 },
    { ...staticEntry, basePath: '/slides' },
    { ...staticEntry, deckId: '' },
    { ...staticEntry, pageCount: 0 },
    { ...staticEntry, pageCount: Number.MAX_SAFE_INTEGER + 1 },
    { ...staticEntry, features: { ...staticEntry.features, print: 'false' } },
    { ...staticEntry, features: { ...staticEntry.features, clickTotals: [0, 2] } },
    { ...staticEntry, clickTotals: [0, 2] },
  ]) {
    const bridge = createBridge({ ...staticOptions, staticEntry: context });
    await bridge.flush();
    assert.equal(bridge.messages.length, 1);
    assert.match(bridge.messages[0].nativeFailure.message, /invalid Slidock static entry/);
  }
});

test('static bridge rejects invalid initial routes and duplicate native query values', async () => {
  const expectedPath = '/slides/topic/deep/1/';
  const failures = [
    ['/slides2/topic/deep/1/', 'clicks=0'],
    ['/slides/topic/other/1/', 'clicks=0'],
    ['/slides/topic/deep/1', 'clicks=0'],
    ['/slides/topic/deep/01/', 'clicks=0'],
    ['/slides/topic/deep/3/', 'clicks=0'],
    ['/slides/topic/deep/presenter/1/', 'clicks=0'],
    [expectedPath, 'probe=present'],
    [expectedPath, 'clicks=0&cl%69cks=0'],
    [expectedPath, 'clicks='],
    [expectedPath, 'clicks=-1'],
    [expectedPath, 'clicks=1e0'],
    [expectedPath, 'clicks=4294967296'],
    ...[
      'nativeProtocol=1',
      'nativeParentOrigin=https://host.test',
      'nativeMount=mount',
      'nativePreview=true&nativePreview=true',
      'embedded=true&embedded=true',
    ].map((duplicate) => [expectedPath, `clicks=0&${duplicate}`]),
  ];
  for (const [path, query] of failures) {
    const bridge = createBridge({
      ...staticOptions,
      initialUrl: `https://slides.test${path}?${nativeQuery}&${query}`,
    });
    await bridge.flush();
    assert.equal(bridge.messages.length, 1);
    assert.match(
      bridge.messages[0].nativeFailure?.message,
      /invalid initial static playback/,
      path,
    );
  }
});

test('static bridge activates only in an opted-in native frame with a pathless parent origin', async () => {
  for (const overrides of [
    { standalone: true },
    { initialUrl: staticOptions.initialUrl.replace('nativeProtocol=1', 'nativeProtocol=2') },
    {
      initialUrl: staticOptions.initialUrl.replace(
        'https://host.test',
        'https://host.test/slides/',
      ),
    },
  ]) {
    const bridge = createBridge({ ...staticOptions, ...overrides });
    await bridge.flush();
    assert.deepEqual(bridge.messages, []);
  }
});

test('static bridge cancels anchor clicks outside the selected deck playback routes', () => {
  const bridge = createBridge(staticOptions);
  const navigate = (href, target = null) => {
    const link = new FakeElement(['a[href]', 'a,button']);
    link.getAttribute = (name) => (name === 'href' ? href : target);
    const event = new FakeMouseEvent('click', { target: link });
    bridge.event(event);
    return event.defaultPrevented === true;
  };
  assert.equal(navigate('/slides/topic/deep/2/'), false);
  for (const href of [
    '/slides/topic/deep/3/',
    '/slides/topic/deep/presenter/1/',
    '/slides2/topic/deep/1/',
    '/slides/topic/other/1/',
    'https://other.test/slides/topic/deep/1/',
  ])
    assert.equal(navigate(href), true, href);
  assert.equal(navigate('/slides/topic/deep/1/', '_blank'), true);
});

test('a re-entering slide may become transparent after the first visibility check', async () => {
  const bridge = createBridge();
  bridge.send(1);
  await bridge.flush();
  await bridge.frame('0');
  await bridge.frame('0');
  assert.equal(
    bridge.messages.some((message) => message.nativeFailure),
    false,
  );
  assert.equal(
    bridge.messages.some((message) => message.nativeRendered),
    false,
  );
  await bridge.frame('0');
  await bridge.frame('0.2');
  await bridge.frame('0.5');
  await bridge.frame('1');
  const reports = bridge.messages.filter((message) => message.nativeRendered);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].nativeRendered.sessionRevision, 1);
  assert.equal(reports[0].nativeRendered.loaded, true);
});

test('a slide that stays transparent still fails within the existing render deadline', async () => {
  const bridge = createBridge();
  bridge.send(1);
  await bridge.flush();
  await bridge.frame('0');
  await bridge.frame('0');
  await bridge.frame('0', 12001);
  const failures = bridge.messages.filter((message) => message.nativeFailure);
  assert.equal(failures.length, 1);
  assert.match(failures[0].nativeFailure.message, /current slide did not become visible/);
  assert.equal(
    bridge.messages.some((message) => message.nativeRendered),
    false,
  );
});

test('a newer state supersedes the state waiting for a re-entering slide', async () => {
  const bridge = createBridge();
  bridge.send(1);
  await bridge.flush();
  await bridge.frame('0');
  await bridge.frame('0');
  bridge.send(2);
  await bridge.flush();
  await bridge.frame('1');
  await bridge.frame('1');
  await bridge.frame('1');
  const reports = bridge.messages.filter((message) => message.nativeRendered);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].nativeRendered.sessionRevision, 2);
  assert.equal(
    bridge.messages.some((message) => message.nativeFailure),
    false,
  );
});

const withinSlide = () => new FakeElement(['#slide-content']);
const sample = (kind, fields = {}) => ({
  kind,
  u: 0.4,
  v: 0.5,
  w: 700,
  h: 393,
  button: -1,
  buttons: 0,
  mods: 0,
  page: 1,
  clickIndex: 0,
  ...fields,
});
const physical = (type, target, fields = {}) =>
  new FakePointerEvent(type, {
    target,
    clientX: 480,
    clientY: 300,
    button: 0,
    buttons: 0,
    pointerType: 'mouse',
    isTrusted: true,
    ...fields,
  });

async function drawSlide(bridge) {
  bridge.send(1);
  await bridge.flush();
  await bridge.frame('1');
  await bridge.frame('1');
}

test('main-frame input passes the slide mouse and blocks navigation, touch and preview', () => {
  const bridge = createBridge();
  const content = withinSlide();
  const nav = new FakeElement(['#slide-content', 'nav', 'a,button']);
  const margin = new FakeElement();
  assert.equal(bridge.event(physical('pointerdown', content)), false);
  assert.equal(bridge.event(physical('pointerdown', margin)), true);
  assert.equal(bridge.event(physical('pointerdown', nav)), true);
  assert.equal(bridge.event(physical('pointerdown', content, { pointerType: 'touch' })), true);
  assert.equal(bridge.event(new FakeMouseEvent('touchstart', { target: content })), true);
  assert.equal(bridge.event(physical('click', content)), false);
  assert.equal(bridge.event(physical('click', nav)), true);
  assert.equal(bridge.event(physical('contextmenu', content)), true);
  const preview = createBridge({ preview: true });
  assert.equal(preview.event(physical('pointerdown', content)), true);
  assert.equal(
    preview.event(physical('click', new FakeElement(['#slide-content', 'a,button']))),
    true,
  );
});

test('capture is opt-in and groups motion and matching wheel deltas in order', async () => {
  const bridge = createBridge();
  const content = withinSlide();
  await drawSlide(bridge);
  const ready = bridge.messages[0].nativeBridgeReady;
  assert.equal(ready.protocolVersion, 1);
  assert.equal(ready.pointerProtocol, 3);
  assert.equal(ready.trustedInput, true);
  const samples = () => bridge.messages.filter(({ nativePointer }) => nativePointer);
  bridge.control({ nativePointerCapture: true }, 'https://untrusted.test');
  bridge.event(physical('pointerdown', content));
  assert.equal(samples().length, 0);
  bridge.control({ nativePointerCapture: true });
  bridge.event(physical('pointermove', content, { clientX: 200 }));
  bridge.event(physical('pointermove', content));
  assert.equal(samples().length, 0);
  await bridge.frame('1');
  assert.equal(samples().length, 1);
  assert.equal(samples()[0].documentToken, ready.documentToken);
  assert.equal(samples()[0].nativePointer.u, 0.5);

  bridge.event(physical('pointermove', content));
  for (const deltaY of [20, 30])
    bridge.event(
      new FakeWheelEvent('wheel', {
        target: content,
        clientX: 480,
        clientY: 300,
        button: 0,
        buttons: 0,
        deltaMode: 0,
        deltaX: 0,
        deltaY,
        deltaZ: 0,
        isTrusted: true,
      }),
    );
  bridge.event(physical('pointerdown', content, { buttons: 1 }));
  assert.deepEqual(
    samples().map(({ nativePointer }) => nativePointer.kind),
    ['move', 'move', 'wheel', 'down'],
  );
  assert.equal(samples()[2].nativePointer.dy, 50);
  bridge.event(physical('pointermove', new FakeElement(), { clientX: -1, buttons: 0 }));
  assert.equal(samples().at(-1).nativePointer.kind, 'cancel');
  bridge.event(physical('pointermove', content));
  bridge.event(physical('pointermove', new FakeElement(), { clientX: -1 }));
  bridge.event(physical('pointermove', new FakeElement(), { clientX: -2 }));
  assert.deepEqual(
    samples()
      .slice(-2)
      .map(({ nativePointer }) => nativePointer.kind),
    ['move', 'leave'],
  );
  bridge.event(physical('pointermove', content));
  bridge.control({ nativePointerCapture: false });
  await bridge.frame('1');
  assert.equal(samples().at(-1).nativePointer.kind, 'leave');
});

test('replay keeps the down target, maps canvas deltas and DOM positions, and resets the drag', async () => {
  const bridge = createBridge();
  await drawSlide(bridge);
  const send = (kind, fields) => bridge.control({ nativePointerReplay: sample(kind, fields) });
  for (const [element, delta] of [
    [new FakeCanvas(['#slide-content']), true],
    [withinSlide(), false],
  ]) {
    const other = withinSlide();
    bridge.target(element);
    send('down', { button: 0, buttons: 1 });
    const start = element.events[0];
    assert.equal(start.pointerType, 'mouse');
    assert.equal(start.pointerId, 1);
    assert.equal(start.isPrimary, true);
    bridge.target(other);
    send('move', { u: 0.6, v: 0.7, buttons: 1 });
    send('up', { u: 0.65, v: 0.7, button: 0 });
    assert.equal(other.events.length, 0);
    assert.deepEqual(
      element.events.map(({ type }) => type),
      ['pointerdown', 'mousedown', 'pointermove', 'mousemove', 'pointerup', 'mouseup'],
    );
    const move = element.events[2];
    assert.ok(Math.abs(move.clientX - (delta ? 0.4 * 960 + 0.2 * 700 : 0.6 * 960)) < 1e-6);
    assert.ok(Math.abs(move.clientY - (delta ? 300 + 0.2 * 393 : 30 + 0.7 * 540)) < 1e-6);
  }

  const content = withinSlide();
  content.preventPointerDown = true;
  bridge.target(content);
  send('down', { button: 0, buttons: 1 });
  send('move', { buttons: 1 });
  send('up', { page: 2 });
  send('up', { clickIndex: 1 });
  send('reset');
  send('up');
  send('click', { button: 0 });
  assert.deepEqual(
    content.events.map(({ type }) => type),
    ['pointerdown', 'pointermove', 'pointercancel', 'click'],
  );
  const link = new FakeElement(['#slide-content', 'a[href]']);
  bridge.target(link);
  send('click', { button: 0 });
  assert.equal(link.events.length, 0);
});

test('cancel and reset release a mouse drag on its down target using the original button', async () => {
  const bridge = createBridge();
  await drawSlide(bridge);
  const send = (kind, fields) => bridge.control({ nativePointerReplay: sample(kind, fields) });
  for (const kind of ['cancel', 'reset']) {
    const target = withinSlide();
    const other = withinSlide();
    bridge.target(target);
    send('down', { button: 2, buttons: 2 });
    bridge.target(other);
    send('move', { u: 0.6, button: -1, buttons: 2 });
    send(kind);
    send('up', { button: 2 });
    assert.equal(other.events.length, 0);
    assert.deepEqual(
      target.events.slice(-2).map(({ type, button, buttons }) => [type, button, buttons]),
      [
        ['pointercancel', -1, 0],
        ['mouseup', 2, 0],
      ],
    );
    assert.equal(target.events.at(-1).clientX, target.events[2].clientX);
  }
});

const click = (clickIndex) => sample('click', { button: 0, clickIndex });
const reports = (bridge) => bridge.messages.flatMap(({ nativeRendered }) => nativeRendered ?? []);
const acks = (bridge) =>
  bridge.messages.flatMap(({ nativePointerReplayed }) => nativePointerReplayed ?? []);
const inputs = (bridge) =>
  bridge.messages.filter(({ nativeInput, nativeEscape, nativePointer }) =>
    Boolean(nativeInput || nativeEscape || nativePointer),
  );
const key = (key, init) => new FakeMouseEvent('keydown', { key, ...init });

test('batch replay hits overlapping targets in 0→1→0 order and acknowledges after restoring', async () => {
  const bridge = createBridge();
  await drawSlide(bridge);
  const targets = [withinSlide(), withinSlide()];
  const order = [];
  const microtasks = [];
  for (const [i, target] of targets.entries()) {
    const dispatch = target.dispatchEvent.bind(target);
    target.dispatchEvent = (event) => {
      assert.deepEqual(microtasks, order);
      bridge.event(physical(event.type, target));
      queueMicrotask(() => microtasks.push(i));
      order.push(i);
      return dispatch(event);
    };
  }
  bridge.target((clickIndex) => targets[clickIndex]);
  bridge.control({ nativePointerCapture: true });
  bridge.event(physical('pointermove', targets[0]));
  bridge.control({
    nativePointerReplayLog: { id: 4, samples: [click(0), click(0), click(1), click(0)] },
  });
  bridge.control({ nativePointerReplayCancel: 4 }, 'https://host.test', false);
  bridge.control({ nativePointerReplayCancel: 3 });
  await bridge.flush();
  assert.deepEqual(order, []);
  for (const expected of [[], [0, 0], [0, 0], [0, 0, 1], [0, 0, 1], [0, 0, 1, 0]]) {
    bridge.event(physical('click', targets[bridge.currentClick()]));
    bridge.event(key('Enter', { isTrusted: true }));
    await bridge.frame('1');
    assert.deepEqual(order, expected);
    assert.deepEqual(acks(bridge), []);
  }
  assert.deepEqual(microtasks, order);
  assert.deepEqual(inputs(bridge), []);
  await bridge.frame('1');
  assert.deepEqual(acks(bridge), []);
  await bridge.frame('1');
  assert.deepEqual(acks(bridge), [4]);
  assert.equal(
    bridge.messages.at(-1).documentToken,
    bridge.messages[0].nativeBridgeReady.documentToken,
  );
  assert.deepEqual(
    reports(bridge).map(({ clickIndex }) => clickIndex),
    [0],
  );
  assert.deepEqual(
    bridge.replacements.map(({ query }) => query.clicks),
    ['0', '0', '1', '0', '0'],
  );
  for (const { query } of bridge.replacements) {
    assert.equal(query.nativeMount, 'mount');
    assert.equal(query.revision, 'abc');
    assert.equal(query.embedded, 'true');
  }
  bridge.event(physical('click', targets[0]));
  assert.equal(inputs(bridge).at(-1).nativePointer.clickIndex, 0);
});

test('replay waits another frame when the click target shifts after Vue updates', async () => {
  const bridge = createBridge();
  await drawSlide(bridge);
  const content = withinSlide();
  let x = 0;
  content.getBoundingClientRect = () => ({ x, y: 0, width: 100, height: 100 });
  bridge.clickTargets([content]);
  bridge.target(content);
  bridge.control({ nativePointerReplayLog: { id: 4, samples: [click(1)] } });
  await bridge.flush();
  await bridge.frame('1');
  x = 10;
  await bridge.frame('1');
  assert.equal(content.events.length, 0);
  await bridge.frame('1');
  assert.equal(content.events.length, 1);
  await bridge.frame('1');
  await bridge.frame('1');
  assert.deepEqual(acks(bridge), [4]);
});

test('a state race keeps replay serialized and acknowledges only after the newest state renders', async () => {
  let release;
  const heldRoute = new Promise((resolve) => (release = resolve));
  const bridge = createBridge({
    beforeReplace: ({ clicks }) => (clicks === '1' ? heldRoute : undefined),
  });
  await drawSlide(bridge);
  const content = withinSlide();
  bridge.target(content);
  bridge.control({ nativePointerReplayLog: { id: 4, samples: [click(1), click(0)] } });
  await bridge.flush();
  bridge.send(2, 2);
  bridge.send(3, 3);
  assert.deepEqual(
    bridge.replacements.map(({ query }) => query.clicks),
    ['0', '1'],
  );
  release();
  await bridge.flush();
  for (let i = 0; i < 4; i++) await bridge.frame('1');
  assert.equal(content.events.length, 2);
  assert.equal(bridge.replacements.at(-1).query.clicks, '3');
  bridge.send(4, 4);
  await bridge.frame('1');
  await bridge.frame('1');
  assert.deepEqual(acks(bridge), []);
  await bridge.frame('1');
  assert.deepEqual(
    reports(bridge).map(({ sessionRevision, clickIndex }) => [sessionRevision, clickIndex]),
    [
      [1, 0],
      [4, 4],
    ],
  );
  assert.deepEqual(acks(bridge), [4]);
  assert.equal(bridge.currentClick(), 4);
});

for (const stop of ['cancel', 'timeout', 'cancel during restore', 'timeout during restore']) {
  test(`batch ${stop} restores the latest state without acknowledging the batch`, async () => {
    const bridge = createBridge();
    await drawSlide(bridge);
    const content = withinSlide();
    bridge.target(content);
    bridge.control({ nativePointerCapture: true });
    bridge.control({ nativePointerReplayLog: { id: 4, samples: [click(1)] } });
    await bridge.flush();
    const restoring = stop.endsWith('during restore');
    if (restoring) {
      await bridge.frame('1');
      await bridge.frame('1');
    }
    if (stop.startsWith('cancel')) bridge.control({ nativePointerReplayCancel: 4 });
    bridge.send(2, 2);
    await bridge.frame('1', stop.startsWith('timeout') ? 5001 : 16);
    await bridge.frame('1');
    await bridge.frame('1');
    assert.equal(content.events.length, restoring ? 1 : 0);
    assert.deepEqual(acks(bridge), []);
    assert.deepEqual(
      reports(bridge).map(({ clickIndex }) => clickIndex),
      [0, 2],
    );
    bridge.event(physical('click', content));
    assert.equal(inputs(bridge).at(-1).nativePointer.clickIndex, 2);
  });
}

test('synthetic keys remain blocked and synthetic pointer or parent events cannot forward input', async () => {
  const bridge = createBridge();
  await drawSlide(bridge);
  const content = withinSlide();
  bridge.control({ nativePointerCapture: true }, 'https://host.test', false);
  bridge.event(physical('click', content));
  assert.deepEqual(inputs(bridge), []);
  bridge.control({ nativePointerCapture: true });
  for (const name of ['Enter', 'B', 'Escape']) {
    const event = key(name);
    assert.equal(bridge.event(event), true);
    assert.equal(event.defaultPrevented, true);
  }
  const keyup = new FakeMouseEvent('keyup', { key: 'Enter' });
  assert.equal(bridge.event(keyup), true);
  assert.equal(keyup.defaultPrevented, true);
  for (const type of [
    'click',
    'pointerdown',
    'pointermove',
    'pointerup',
    'pointercancel',
    'pointerout',
  ]) {
    bridge.event(physical(type, content, { isTrusted: false, relatedTarget: null }));
  }
  bridge.event(new FakeWheelEvent('wheel', { target: content, clientX: 480, clientY: 300 }));
  assert.deepEqual(inputs(bridge), []);
  bridge.event(key('Enter', { isTrusted: true }));
  bridge.event(key('B', { isTrusted: true }));
  bridge.event(key('Escape', { isTrusted: true }));
  const editor = new FakeElement([
    'input,textarea,select,[contenteditable=true],[contenteditable=""]',
  ]);
  const editing = key('Enter', { target: editor, isTrusted: true });
  assert.equal(bridge.event(editing), true);
  assert.equal(editing.defaultPrevented, undefined);
  bridge.event(physical('pointerdown', content, { buttons: 1 }));
  bridge.event(physical('pointerup', content, { isTrusted: false }));
  bridge.event({ type: 'blur', isTrusted: false });
  assert.equal(inputs(bridge).at(-1).nativePointer.kind, 'down');
  bridge.event({ type: 'blur', isTrusted: true });
  assert.deepEqual(
    inputs(bridge).map(
      ({ nativeInput, nativeEscape, nativePointer }) =>
        nativeInput ?? (nativeEscape ? 'escape' : nativePointer.kind),
    ),
    ['next', 'toggleBlackout', 'escape', 'down', 'cancel'],
  );
});

test('QA requires a document-bound token from the real parent and consumes it once', async () => {
  const bridge = createBridge();
  await drawSlide(bridge);
  const content = withinSlide();
  bridge.target(content);
  bridge.control({ nativePointerCapture: true });
  const { documentToken } = bridge.messages[0].nativeBridgeReady;
  const token = 'random-test-token-from-host';
  const arm = { nativeQaArm: { documentToken, token } };
  const command = { nativeQaToken: token, nativeTestPointer: [click(0)], nativeTestKey: 'Enter' };
  bridge.control({ nativeTestPointer: [click(0)], nativeTestKey: 'Enter' });
  bridge.control(arm, 'https://evil.test');
  bridge.control(arm, 'https://host.test', false);
  bridge.control({ nativeQaArm: { documentToken: 'stale', token } });
  bridge.control(command);
  assert.deepEqual(inputs(bridge), []);
  assert.equal(content.events.length, 0);
  bridge.control(arm);
  bridge.control(command, 'https://host.test', false);
  assert.deepEqual(inputs(bridge), []);
  bridge.control(command);
  assert.equal(content.events.length, 1);
  assert.equal(content.events[0].isTrusted, false);
  assert.equal(inputs(bridge)[0].nativePointer.w, 960);
  assert.equal(inputs(bridge)[0].nativePointer.h, 540);
  assert.deepEqual(
    inputs(bridge).map(({ nativePointer, nativeInput }) => nativePointer?.kind ?? nativeInput),
    ['click', 'next'],
  );
  bridge.control(command);
  bridge.control(arm);
  bridge.control(command);
  assert.equal(content.events.length, 1);
  assert.equal(inputs(bridge).length, 2);
});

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

function createBridge({ preview = false } = {}) {
  const messages = [];
  const listeners = new Map();
  const frames = [];
  let now = 0;
  let opacity = '0.000001';
  const slide = {
    dataset: { slidevNo: '1' },
    textContent: 'Slide one',
    getBoundingClientRect: () => ({ width: 980 }),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const location = new URL(
    'https://slides.test/deck/1?nativeProtocol=1&nativeParentOrigin=https://host.test&nativeMount=mount',
  );
  if (preview) location.searchParams.set('nativePreview', 'true');
  let hit = null;
  const parent = { postMessage: (message) => messages.push(message) };
  const router = {
    currentRoute: { value: { query: { clicks: '0' } } },
    async replace({ path, query }) {
      location.pathname = `/deck${path}`;
      router.currentRoute.value = { query };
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
    elementFromPoint: () => hit,
  };
  const window = {
    __slidevLabNative: { router, slides: [{ load: async () => ({ default: {} }) }] },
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
    parent,
    Element: FakeElement,
    HTMLCanvasElement: FakeCanvas,
    Node: FakeElement,
    PointerEvent: FakePointerEvent,
    MouseEvent: FakeMouseEvent,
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
    control(data, origin = 'https://host.test') {
      for (const listener of listeners.get('message')) listener({ source: parent, origin, data });
    },
    send(sessionRevision) {
      for (const listener of listeners.get('message'))
        listener({
          source: parent,
          origin: 'https://host.test',
          data: { nativeState: { deckId: 'deck', page: 1, clickIndex: 0, sessionRevision } },
        });
    },
    async flush() {
      // Drain promise continuations without advancing the controlled animation frames.
      await new Promise((resolve) => setImmediate(resolve));
    },
    async frame(nextOpacity, elapsed = 16) {
      opacity = nextOpacity;
      now += elapsed;
      const pending = frames.splice(0);
      assert.ok(pending.length, 'bridge is waiting for a rendering frame');
      for (const callback of pending) callback(now);
      await this.flush();
    },
  };
}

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
  assert.equal(ready.pointerProtocol, 2);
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

test('batch replay applies samples in order at the rendered click index without capture', async () => {
  const bridge = createBridge();
  await drawSlide(bridge);
  const content = withinSlide();
  const dispatched = content.dispatchEvent.bind(content);
  const microtasks = [];
  content.dispatchEvent = (event) => {
    bridge.event(physical(event.type, content));
    queueMicrotask(() => microtasks.push(event.type));
    return dispatched(event);
  };
  bridge.target(content);
  bridge.control({ nativePointerCapture: true });
  bridge.control({
    nativePointerReplayLog: {
      id: 4,
      samples: [
        sample('down', { clickIndex: 7 }),
        sample('up', { clickIndex: 8 }),
        sample('click', { clickIndex: 9 }),
      ],
    },
  });
  await bridge.flush();
  assert.deepEqual(
    content.events.map(({ type }) => type),
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'],
  );
  assert.deepEqual(
    microtasks,
    content.events.map(({ type }) => type),
  );
  assert.equal(
    bridge.messages.some((message) => message.nativePointer),
    false,
  );
  await bridge.frame('1');
  assert.equal(
    bridge.messages.some((message) => message.nativePointerReplayed),
    false,
  );
  await bridge.frame('1');
  const ready = bridge.messages[0].nativeBridgeReady;
  const replayed = bridge.messages.at(-1);
  assert.equal(replayed.nativePointerReplayed, 4);
  assert.equal(replayed.documentToken, ready.documentToken);
  bridge.event(physical('pointerdown', content));
  assert.equal(bridge.messages.at(-1).nativePointer.kind, 'down');
});

import assert from 'node:assert/strict';
import vm from 'node:vm';
import test from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { ForwardReceiver, ForwardSender } from '../src/input-forward.ts';

const source = fileURLToPath(new URL('../src/frame-controller.ts', import.meta.url));
const compiled = await build({
  entryPoints: [source],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  write: false,
  logLevel: 'silent',
});

class FakeFrame {
  constructor(id) {
    this.id = id;
    this.src = '';
    this.listeners = new Map();
    this.messages = [];
    this.children = [];
    this.attrs = new Map();
    this.classes = new Set();
    this.classList = {
      add: (value) => this.classes.add(value),
      remove: (value) => this.classes.delete(value),
    };
    this.contentWindow = { postMessage: (...message) => this.messages.push(message) };
  }

  cloneNode() {
    return new FakeFrame(this.id);
  }

  removeAttribute(name) {
    this.attrs.delete(name);
    if (name === 'src') this.src = '';
    if (name === 'id') this.id = '';
  }

  setAttribute(name, value) {
    this.attrs.set(name, value);
  }

  after(frame) {
    this.children.push(frame);
  }

  addEventListener(name, callback) {
    this.listeners.set(name, callback);
  }

  dispatch(name) {
    this.listeners.get(name)?.();
  }
}

function createController({ decks = [] } = {}) {
  const timers = new Map();
  const timerIds = new Set();
  let nextTimerId = 0;
  const window = {
    setTimeout(callback, delay) {
      const id = ++nextTimerId;
      timerIds.add(id);
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      timerIds.delete(id);
      timers.delete(id);
    },
  };
  const context = vm.createContext({
    URL,
    URLSearchParams,
    document: { activeElement: null },
    location: { origin: 'tauri://localhost' },
    performance: { now: () => 12 },
    window,
  });
  vm.runInContext(compiled.outputFiles[0].text, context);
  const frame = new FakeFrame('deck');
  const controller = new window.NativeFrameController(frame, {
    origin: 'https://slides.example.test',
    decks,
  });
  return { controller, frame, timerIds, timers };
}

const state = (overrides = {}) => ({
  deckId: 'course/topic-one',
  revision: 'revision-A',
  page: 1,
  clickIndex: 0,
  blackout: false,
  sessionRevision: 1,
  timer: { elapsedMs: 0, startedAt: null },
  ...overrides,
});

const playbackDeck = {
  id: 'course/topic-one',
  revision: 'revision-A',
  entry: '/course/topic-one/1',
  clickTotals: [0, 1],
  playback: { kind: 'revision-query', parameter: 'revision' },
};

function reportFor(overrides = {}) {
  return {
    url: 'https://slides.example.test/course/topic-one/1?revision=revision-A',
    deckId: 'course/topic-one',
    page: 1,
    clickIndex: 0,
    sessionRevision: 1,
    documentToken: 'document-1',
    loaded: true,
    text: 'Topic one',
    clickElements: [],
    ...overrides,
  };
}

test('revision-query frames pin the content URL, retain native flags, and reject mismatched acknowledgements', () => {
  const { controller, frame, timerIds } = createController({ decks: [playbackDeck] });
  const initial = state();
  controller.update(initial);
  const initialUrl = new URL(frame.src);
  assert.equal(initialUrl.searchParams.get('revision'), 'revision-A');
  assert.equal(initialUrl.searchParams.get('clicks'), '0');
  assert.equal(initialUrl.searchParams.get('embedded'), 'true');
  assert.equal(initialUrl.searchParams.get('nativeProtocol'), '1');
  assert.equal(initialUrl.searchParams.get('nativeParentOrigin'), 'tauri://localhost');

  const mount = initialUrl.searchParams.get('nativeMount');
  const readyEvent = {
    source: frame.contentWindow,
    origin: 'https://slides.example.test',
    data: {
      nativeBridgeReady: {
        protocolVersion: 1,
        deckId: initial.deckId,
        documentToken: 'document-1',
        mount,
      },
    },
  };
  assert.equal(controller.message(readyEvent), true);
  const timer = controller.active.timer;
  assert.equal(timerIds.has(timer), true);

  const mismatched = reportFor({
    url: 'https://slides.example.test/course/topic-one/1?revision=revision-B',
  });
  assert.equal(controller.message({ ...readyEvent, data: { nativeRendered: mismatched } }), true);
  assert.equal(controller.stats.acknowledgements, 0);
  assert.equal(controller.active.timer, timer);
  assert.equal(timerIds.has(timer), true);

  frame.dispatch('load');
  assert.equal(frame.messages.length, 2, 'a repeated load resends state without changing src');
  assert.equal(new URL(frame.src).searchParams.get('revision'), 'revision-A');

  const accepted = reportFor();
  controller.message({ ...readyEvent, data: { nativeRendered: accepted } });
  assert.equal(controller.stats.acknowledgements, 1);
  assert.equal(controller.active.timer, null);
  assert.equal(timerIds.has(timer), false);
});

test('v1 frames keep their original URL and do not require a revision query in acknowledgements', () => {
  const v1Deck = { ...playbackDeck };
  delete v1Deck.playback;
  const { controller, frame } = createController({ decks: [v1Deck] });
  const initial = state();
  controller.update(initial);
  const url = new URL(frame.src);
  assert.equal(url.searchParams.has('revision'), false);

  const mount = url.searchParams.get('nativeMount');
  const event = {
    source: frame.contentWindow,
    origin: 'https://slides.example.test',
    data: {
      nativeBridgeReady: {
        protocolVersion: 1,
        deckId: initial.deckId,
        documentToken: 'document-1',
        mount,
      },
    },
  };
  controller.message(event);
  controller.message({
    ...event,
    data: {
      nativeRendered: reportFor({
        url: 'https://slides.example.test/course/topic-one/1',
      }),
    },
  });
  assert.equal(controller.stats.acknowledgements, 1);
});

test('Escape is accepted only from the active authenticated slide, never preview', () => {
  const { controller, frame } = createController({ decks: [playbackDeck] });
  let escapes = 0;
  controller.callbacks.onEscape = () => escapes++;
  controller.update(state());
  const event = {
    source: frame.contentWindow,
    origin: 'https://slides.example.test',
    data: { nativeEscape: true, documentToken: 'document-1' },
  };
  controller.message(event);
  assert.equal(escapes, 0, 'not ready');
  controller.message({
    ...event,
    data: {
      nativeBridgeReady: {
        protocolVersion: 1,
        deckId: state().deckId,
        documentToken: 'document-1',
        mount: new URL(frame.src).searchParams.get('nativeMount'),
      },
    },
  });
  controller.message({ ...event, origin: 'https://untrusted.example' });
  controller.message({ ...event, source: {} });
  controller.message({ ...event, data: { nativeEscape: true, documentToken: 'stale' } });
  assert.equal(escapes, 0);
  controller.message(event);
  assert.equal(escapes, 1);
  controller.preview = true;
  controller.message(event);
  assert.equal(escapes, 1);
  assert.equal(controller.latest.page, 1);
});

function readyEvent(frame, session, token) {
  return {
    source: frame.contentWindow,
    origin: 'https://slides.example.test',
    data: {
      nativeBridgeReady: {
        deckId: session.deckId,
        protocolVersion: 1,
        documentToken: token,
        mount: new URL(frame.src).searchParams.get('nativeMount'),
      },
    },
  };
}

test('prepare keeps the active frame and promotes a validated candidate only on commit', async () => {
  const { controller, frame } = createController();
  const initial = state();
  controller.update(initial);
  const candidate = state({ deckId: 'course/topic-two', sessionRevision: 2 });
  const preparation = controller.prepare(candidate);
  const spare = controller.standby.frame;
  assert.equal(controller.active.frame, frame);
  assert.equal(frame.id, 'deck');
  assert.equal(spare.classes.has('native-standby'), true);
  const ready = readyEvent(spare, candidate, 'candidate-token');
  controller.message(ready);
  const report = reportFor({
    deckId: candidate.deckId,
    sessionRevision: 2,
    url: 'https://slides.example.test/course/topic-two/1',
    documentToken: 'candidate-token',
  });
  controller.message({ ...ready, data: { nativeRendered: { ...report, sessionRevision: 1 } } });
  assert.equal(controller.stats.acknowledgements, 0);
  controller.message({ ...ready, data: { nativeRendered: report } });
  assert.equal(await preparation, 'ready');
  assert.equal(controller.active.frame, frame);
  assert.equal(controller.stats.swaps, 0);
  controller.update(candidate);
  assert.equal(controller.active.frame, spare);
  assert.equal(spare.id, 'deck');
  assert.equal(controller.stats.swaps, 1);
});

test('failed and superseded preparations leave the active session and reject the old mount', async () => {
  const { controller, frame } = createController();
  const initial = state();
  controller.update(initial);
  const candidate = state({ deckId: 'course/topic-two', sessionRevision: 2 });
  const replaced = controller.prepare(candidate);
  const spare = controller.standby.frame;
  const oldReady = readyEvent(spare, candidate, 'first-token');
  const replacement = controller.prepare(candidate);
  assert.equal(await replaced, 'cancelled');
  assert.notEqual(
    oldReady.data.nativeBridgeReady.mount,
    new URL(spare.src).searchParams.get('nativeMount'),
  );
  controller.message(oldReady);
  assert.equal(controller.standby.token, null);
  const current = readyEvent(spare, candidate, 'second-token');
  controller.message(current);
  controller.message({
    ...current,
    data: {
      nativeFailure: {
        message: 'fixture failure',
        mount: current.data.nativeBridgeReady.mount,
        documentToken: 'second-token',
      },
    },
  });
  assert.equal(await replacement, 'failed');
  controller.discardPreparation();
  assert.equal(spare.src, '');
  assert.equal(controller.active.frame, frame);
  assert.equal(controller.latest.deckId, initial.deckId);
});

const pointerSample = {
  kind: 'move',
  u: 0.5,
  v: 0.5,
  w: 960,
  h: 540,
  button: -1,
  buttons: 0,
  mods: 0,
  page: 1,
  clickIndex: 0,
};
function pointerReady(frame, session, token, version = 1) {
  const event = readyEvent(frame, session, token);
  event.data.nativeBridgeReady.pointerProtocol = version;
  return event;
}

test('pointer capture and replay are limited to the authenticated active main frame', async () => {
  const { controller, frame } = createController();
  const accepted = [];
  controller.callbacks.onPointer = (event) => accepted.push(event);
  const initial = state();
  controller.update(initial);
  controller.setPointerCapture(true);
  controller.replayPointer(pointerSample);
  assert.equal(frame.messages.length, 0);
  controller.message(readyEvent(frame, initial, 'old'));
  assert.equal(controller.pointerSupported(), false, 'pre-forwarding bridge stays playable');
  const data = { nativePointer: pointerSample, documentToken: 'old' };
  const original = { source: frame.contentWindow, origin: 'https://slides.example.test', data };
  controller.message(original);
  assert.equal(accepted.length, 0);
  controller.message(pointerReady(frame, initial, 'first'));
  assert.equal(controller.pointerSupported(), true);
  assert.equal(frame.messages.at(-1)[0].nativePointerCapture, true);
  controller.message(original);
  controller.message({
    ...original,
    origin: 'https://wrong.test',
    data: { ...data, documentToken: 'first' },
  });
  controller.message({
    ...original,
    data: { ...data, documentToken: 'first', nativePointer: { ...pointerSample, h: 0 } },
  });
  controller.preview = true;
  controller.message({ ...original, data: { ...data, documentToken: 'first' } });
  assert.equal(accepted.length, 0);
  controller.preview = false;
  controller.message({ ...original, data: { ...data, documentToken: 'first' } });
  assert.deepEqual(accepted, [pointerSample]);
  controller.replayPointer(pointerSample);
  assert.equal(frame.messages.at(-1)[0].nativePointerReplay, pointerSample);

  const candidate = state({ deckId: 'course/second', sessionRevision: 2 });
  const preparation = controller.prepare(candidate);
  const spare = controller.standby.frame;
  const ready = pointerReady(spare, candidate, 'second');
  controller.message(ready);
  controller.message({ ...ready, data: { ...data, documentToken: 'second' } });
  assert.equal(accepted.length, 1, 'standby never forwards');
  assert.equal(
    spare.messages.some(([msg]) => 'nativePointerCapture' in msg),
    false,
  );
  controller.message({
    ...ready,
    data: {
      nativeRendered: reportFor({
        deckId: candidate.deckId,
        sessionRevision: 2,
        documentToken: 'second',
      }),
    },
  });
  assert.equal(await preparation, 'ready');
  controller.update(candidate);
  assert.equal(spare.messages.at(-1)[0].nativePointerCapture, true);
  assert.equal(frame.messages.at(-1)[0].nativePointerCapture, false);
  controller.replayPointer(pointerSample);
  assert.equal(spare.messages.at(-1)[0].nativePointerReplay, pointerSample);
});

test('invalid pointer capabilities leave the main frame playable with forwarding disabled', () => {
  const { controller, frame } = createController();
  const initial = state();
  const rendered = [];
  controller.callbacks.onRendered = (report) => rendered.push(report);
  controller.update(initial);
  const ready = pointerReady(frame, initial, 'first', '2');
  controller.message(ready);
  controller.setPointerCapture(true);
  controller.message(renderedMessage(ready, initial));
  assert.equal(rendered[0]?.documentToken, 'first');
  assert.equal(controller.pointerSupported(), false);
  assert.equal(controller.resyncSupported(), false);
  assert.equal(
    frame.messages.some(([data]) => 'nativePointerCapture' in data),
    false,
  );
});

function resyncFixture() {
  const fixture = createController();
  const { controller, frame } = fixture;
  const initial = state();
  const errors = [];
  const rendered = [];
  controller.callbacks.onError = (error) => errors.push(error);
  controller.callbacks.onRendered = (report) => rendered.push(report);
  controller.update(initial);
  const ready = pointerReady(frame, initial, 'old', 2);
  controller.message(ready);
  controller.message(renderedMessage(ready, initial));
  rendered.length = 0;
  return { ...fixture, initial, errors, rendered };
}

function renderedMessage(ready, current) {
  return {
    ...ready,
    data: {
      nativeRendered: reportFor({
        page: current.page,
        clickIndex: current.clickIndex,
        sessionRevision: current.sessionRevision,
        documentToken: ready.data.nativeBridgeReady.documentToken,
      }),
    },
  };
}

const batch = (frame) =>
  frame.messages.findLast(([data]) => data.nativePointerReplayLog)?.[0].nativePointerReplayLog;

function acknowledge(controller, ready, id, documentToken = 'fresh') {
  controller.message({ ...ready, data: { nativePointerReplayed: id, documentToken } });
}

test('standby replay waits for its own acknowledgement and keeps page history ahead of live input', () => {
  const { controller, frame, initial, rendered } = resyncFixture();
  const historical = { ...pointerSample, kind: 'click' };
  const other = { ...historical, page: 2 };
  const live = { ...historical, u: 0.6 };
  assert.equal(controller.pointerSupported(), true);
  assert.equal(controller.resyncSupported(), true);
  controller.resync([historical, other]);
  const spare = controller.standby.frame;
  const ready = pointerReady(spare, initial, 'fresh', 2);
  controller.message(ready);
  controller.replayPointer(live);
  controller.message(renderedMessage(ready, initial));
  const first = batch(spare);
  assert.deepEqual(Array.from(first.samples), [historical, live]);
  assert.equal(frame.id, 'deck');
  assert.equal(rendered.length, 0);
  acknowledge(controller, ready, first.id, 'stale-token');
  acknowledge(controller, ready, first.id + 1);
  assert.equal(controller.active.frame, frame);
  controller.replayPointer({ ...live, u: 0.7 });
  acknowledge(controller, ready, first.id);
  assert.equal(spare.id, 'deck');
  assert.equal(rendered[0].documentToken, 'fresh');
  assert.deepEqual(Array.from(batch(spare).samples), [{ ...live, u: 0.7 }]);

  const next = state({ page: 2, sessionRevision: 2 });
  controller.update(next);
  controller.replayPointer({ ...live, page: 2 });
  controller.message(renderedMessage(ready, next));
  assert.deepEqual(Array.from(batch(spare).samples), [other, { ...live, page: 2 }]);
  controller.replayPointer(other);
  assert.equal(spare.messages.at(-1)[0].nativePointerReplay, other);
  assert.equal(controller.stats.swaps, 1);
});

for (const reason of ['turning forwarding OFF', 'turning resync OFF', 'leaving both ON']) {
  test(`standby document promotion after ${reason} during replay`, async () => {
    const { controller, frame, initial, rendered, timers } = resyncFixture();
    const receiver = new ForwardReceiver({
      resync: (samples) => controller.resync(samples),
      cancelResync: () => controller.discardResync(),
      replay: (event) => controller.replayPointer(event),
      show() {},
      hide() {},
      viewport: () => ({ width: 960, height: 540 }),
    });
    const deliver = async (input) => {
      receiver.receive(input, initial);
      return true;
    };
    const sender = new ForwardSender(deliver, deliver);
    assert.equal(await sender.resync([pointerSample], initial), 'sent');
    const spare = controller.standby.frame;
    const ready = pointerReady(spare, initial, 'fresh', 2);
    controller.message(ready);
    controller.message(renderedMessage(ready, initial));
    const { id } = batch(spare);
    assert.equal(controller.active.frame, frame);

    if (reason === 'turning forwarding OFF') sender.reset(initial);
    if (reason === 'turning resync OFF') sender.cancelResync(initial.deckId);
    await new Promise(setImmediate);
    acknowledge(controller, ready, id);
    assert.equal(timers.size, 0);
    if (reason === 'leaving both ON') {
      assert.equal(controller.active.frame, spare);
      assert.deepEqual(
        rendered.map(({ documentToken }) => documentToken),
        ['fresh'],
      );
    } else {
      controller.message(renderedMessage(ready, initial));
      assert.equal(controller.active.frame, frame);
      assert.equal(spare.src, '');
      assert.deepEqual(rendered, []);
      assert.equal(controller.stats.swaps, 0);
      if (reason === 'turning resync OFF') {
        sender.sample(pointerSample, initial);
        assert.equal(frame.messages.at(-1)[0].nativePointerReplay.kind, 'move');
      } else {
        assert.equal(frame.messages.at(-1)[0].nativePointerReplay.kind, 'reset');
      }
    }
  });
}

test('an acknowledgement from a previous page cannot promote the standby frame', () => {
  const { controller, frame, initial } = resyncFixture();
  const other = { ...pointerSample, page: 2 };
  controller.resync([pointerSample, other]);
  const spare = controller.standby.frame;
  const ready = pointerReady(spare, initial, 'fresh', 2);
  controller.message(ready);
  controller.message(renderedMessage(ready, initial));
  const first = batch(spare);
  const next = state({ page: 2, sessionRevision: 2 });
  controller.update(next);
  assert.equal(frame.messages.at(-1)[0].nativeState.page, 2);
  assert.equal(spare.messages.at(-1)[0].nativeState.page, 2);
  controller.message(renderedMessage(ready, next));
  acknowledge(controller, ready, first.id);
  assert.equal(frame.id, 'deck');
  const second = batch(spare);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(Array.from(second.samples), [other]);
  acknowledge(controller, ready, second.id);
  assert.equal(spare.id, 'deck');
});

for (const reason of [
  'load timeout',
  'replay timeout',
  'bridge failure',
  'prepare',
  'older bridge',
]) {
  test(`resync keeps the old frame on ${reason}`, async () => {
    const { controller, frame, initial, timers, errors } = resyncFixture();
    controller.resync([]);
    const spare = controller.standby.frame;
    const ready = pointerReady(spare, initial, 'fresh', reason === 'older bridge' ? 1 : 2);
    if (reason !== 'load timeout') controller.message(ready);
    if (reason === 'replay timeout') controller.message(renderedMessage(ready, initial));
    if (reason === 'load timeout' || reason === 'replay timeout') {
      const delay = reason === 'load timeout' ? 15_000 : 5_000;
      [...timers.values()].find((timer) => timer.delay === delay).callback();
    } else if (reason === 'bridge failure') {
      controller.message({
        ...ready,
        data: { nativeFailure: { message: 'failed', documentToken: 'fresh', mount: null } },
      });
    } else if (reason === 'prepare') {
      const prepare = controller.prepare(state({ deckId: 'other', sessionRevision: 2 }));
      assert.notEqual(
        ready.data.nativeBridgeReady.mount,
        new URL(spare.src).searchParams.get('nativeMount'),
      );
      controller.discardPreparation();
      assert.equal(await prepare, 'cancelled');
    }
    assert.equal(spare.src, '');
    assert.equal(controller.active.frame, frame);
    assert.deepEqual(errors, []);
    controller.replayPointer(pointerSample);
    assert.equal(frame.messages.at(-1)[0].nativePointerReplay, pointerSample);
  });
}

test('a protocol 1 active bridge still forwards but never starts a resync', () => {
  const { controller, frame } = createController();
  const initial = state();
  controller.update(initial);
  controller.message(pointerReady(frame, initial, 'old'));
  assert.equal(controller.pointerSupported(), true);
  assert.equal(controller.resyncSupported(), false);
  controller.resync([pointerSample]);
  assert.equal(controller.standby, null);
});

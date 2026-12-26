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
    this.parentElement = { setAttribute: (name, value) => this.attrs.set(name, value) };
    this.classes = new Set();
    this.classList = {
      add: (value) => this.classes.add(value),
      remove: (value) => this.classes.delete(value),
    };
    this.contentWindow = {
      location: { href: 'https://slides.example.test' },
      postMessage: (...message) => this.messages.push(message),
    };
  }

  cloneNode() {
    const clone = new FakeFrame(this.id);
    clone.parentElement = this.parentElement;
    return clone;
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

function createController({
  decks = defaultDecks,
  role = 'presenter',
  basePath = '/',
  visible = true,
} = {}) {
  const timers = new Map();
  const timerIds = new Set();
  let nextTimerId = 0;
  let now = 12;
  const window = {
    setTimeout(callback, delay) {
      const id = ++nextTimerId;
      timerIds.add(id);
      timers.set(id, { callback, delay, deadline: now + delay });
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
    document: { activeElement: null, body: { classList: { contains: (name) => name === role } } },
    location: { origin: 'tauri://localhost' },
    performance: { now: () => now },
    window,
  });
  vm.runInContext(compiled.outputFiles[0].text, context);
  const frame = new FakeFrame('deck');
  const controller = new window.NativeFrameController(frame, {
    origin: 'https://slides.example.test',
    basePath,
    decks,
  });
  controller.setAudienceVisible(visible);
  return { controller, frame, timerIds, timers, advance: (ms) => (now += ms) };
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
  routing: { kind: 'legacy-history' },
  playback: { kind: 'revision-query', parameter: 'revision' },
};

const defaultDecks = ['course/topic-one', 'course/topic-two', 'course/second', 'other'].map(
  (id) => ({
    id,
    revision: 'revision-A',
    entry: `/${id}/1`,
    clickTotals: [0, 2, 0],
    routing: { kind: 'legacy-history' },
  }),
);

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

test('directory-index frames validate ready and rendered URLs across page changes and retry', () => {
  const basePath = '/slides/';
  const deck = {
    ...defaultDecks[0],
    entry: '/slides/course/topic-one/1/',
    routing: { kind: 'directory-index' },
  };
  const { controller, frame, advance } = createController({ decks: [deck], basePath });
  const initial = state();
  controller.update(initial);
  const firstUrl = new URL(frame.src);
  assert.equal(firstUrl.pathname, deck.entry);
  const event = (data) =>
    controller.message({ source: frame.contentWindow, origin: firstUrl.origin, data });
  const ready = {
    protocolVersion: 1,
    deckId: deck.id,
    mount: firstUrl.searchParams.get('nativeMount'),
    documentToken: 'static-1',
  };

  const current = state({ page: 2, clickIndex: 1, sessionRevision: 2 });
  controller.update(current);
  frame.dispatch('load');
  for (const url of [
    undefined,
    frame.src.replace('/slides/', '/slides2/'),
    frame.src.replace('/1/', '/1'),
    frame.src.replace('/1/', '/2/'),
    frame.src.replace('nativeProtocol=1', 'nativeProtocol=2'),
    `${frame.src}&nativeProtocol=1`,
    `${frame.src}&clicks=0`,
  ]) {
    event({ nativeBridgeReady: { ...ready, url } });
    assert.equal(controller.documentToken(), null, String(url));
  }
  event({ nativeBridgeReady: { ...ready, url: frame.src } });
  assert.equal(controller.documentToken(), 'static-1');
  assert.equal(frame.messages.at(-1)[0].nativeState.page, 2);
  assert.equal(frame.messages.at(-1)[1], firstUrl.origin);

  const url = `${firstUrl.origin}/slides/course/topic-one/2/?clicks=1&embedded=true`;
  const report = reportFor({
    url,
    page: 2,
    clickIndex: 1,
    sessionRevision: 2,
    documentToken: 'static-1',
  });
  for (const wrong of [
    url.replace('/slides/', '/slides/../slides/'),
    url.replace('/slides/', '/slides2/'),
    url.replace('/2/', '/1/'),
    url.replace('/2/', '/2'),
    url.replace('clicks=1', 'clicks=0'),
    `${url}&clicks=1`,
    `${url}&nativePreview=true`,
  ]) {
    event({ nativeRendered: { ...report, url: wrong } });
    assert.equal(controller.stats.acknowledgements, 0, wrong);
  }
  event({ nativeRendered: report });
  assert.equal(controller.stats.acknowledgements, 1);
  controller.update(state({ page: 3, sessionRevision: 3 }));
  advance(16_000);
  event({ nativeRendered: report });
  controller.retry();
  const retry = new URL(frame.src);
  assert.equal(retry.pathname, '/slides/course/topic-one/3/');
  assert.equal(retry.searchParams.get('clicks'), '0');
  assert.notEqual(retry.searchParams.get('nativeMount'), ready.mount);
});

test('invalid frame entries and page or click indexes do not start navigation', async () => {
  const deck = {
    ...defaultDecks[0],
    entry: '/slides/course/topic-one/1/',
    routing: { kind: 'directory-index' },
  };
  const { controller, frame } = createController({ decks: [deck], basePath: '/slides/' });
  for (const overrides of [
    { deckId: 'unknown' },
    { page: 0 },
    { page: 4 },
    { page: 1.5 },
    { clickIndex: -1 },
    { clickIndex: 2 ** 32 },
    { clickIndex: 1 },
  ]) {
    const invalid = state(overrides);
    assert.equal(await controller.prepare(invalid), 'failed');
    controller.update(invalid);
    assert.equal(frame.src, '');
  }
  const wrong = createController({
    decks: [{ ...deck, entry: '/other/course/topic-one/1/' }],
    basePath: '/slides/',
  });
  wrong.controller.update(state());
  assert.equal(wrong.frame.src, '');
});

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
  assert.equal(frame.messages.length, 0, 'the initial ready waits for load');
  const timer = controller.active.timer;
  assert.equal(timerIds.has(timer), true);
  frame.contentWindow.location.href = 'about:blank';
  frame.dispatch('load');
  assert.equal(frame.messages.length, 0);
  frame.contentWindow.location.href = frame.src;
  frame.dispatch('load');

  const mismatched = reportFor({
    url: 'https://slides.example.test/course/topic-one/1?revision=revision-B',
  });
  assert.equal(controller.message({ ...readyEvent, data: { nativeRendered: mismatched } }), true);
  assert.equal(controller.stats.acknowledgements, 0);
  assert.equal(controller.active.timer, timer);
  assert.equal(timerIds.has(timer), true);

  assert.equal(frame.messages.length, 1);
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
  frame.dispatch('load');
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
  frame.dispatch('load');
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
  controller.message(event);
  assert.equal(escapes, 0);
  controller.message({ ...event, data: { nativeRendered: reportFor() } });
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
  spare.dispatch('load');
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
  if (version === 3) event.data.nativeBridgeReady.trustedInput = true;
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
  frame.dispatch('load');
  controller.message(renderedMessage(readyEvent(frame, initial, 'old'), initial));
  assert.equal(controller.pointerSupported(), false, 'pre-forwarding bridge stays playable');
  const data = { nativePointer: pointerSample, documentToken: 'old' };
  const original = { source: frame.contentWindow, origin: 'https://slides.example.test', data };
  controller.message(original);
  assert.equal(accepted.length, 0);
  const first = pointerReady(frame, initial, 'first');
  controller.message(first);
  assert.equal(controller.pointerSupported(), false);
  frame.dispatch('load');
  controller.message(renderedMessage(first, initial));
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
  spare.dispatch('load');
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
  frame.dispatch('load');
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

const request = (session, requestId = 1) => ({
  requestId,
  deckId: session.deckId,
  revision: session.revision,
  documentToken: 'presenter-doc',
});

function resyncFixture() {
  const fixture = createController();
  const { controller, frame } = fixture;
  const initial = state();
  const errors = [];
  const rendered = [];
  const outcomes = [];
  controller.callbacks.onResyncOutcome = ({ result }) => outcomes.push(result);
  controller.callbacks.onError = (error) => errors.push(error);
  controller.callbacks.onRendered = (report) => rendered.push(report);
  controller.update(initial);
  const ready = pointerReady(frame, initial, 'old', 3);
  frame.dispatch('load');
  controller.message(ready);
  controller.message(renderedMessage(ready, initial));
  rendered.length = 0;
  return { ...fixture, initial, errors, rendered, outcomes };
}

function renderedMessage(ready, current) {
  return {
    ...ready,
    data: {
      nativeRendered: reportFor({
        deckId: current.deckId,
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
  const { controller, frame, initial, rendered, outcomes } = resyncFixture();
  const historical = { ...pointerSample, kind: 'click' };
  const other = { ...historical, page: 2 };
  const live = { ...historical, u: 0.6 };
  assert.equal(controller.pointerSupported(), true);
  assert.equal(controller.resyncSupported(), true);
  controller.resync(request(initial), [historical, other]);
  const spare = controller.standby.frame;
  const ready = pointerReady(spare, initial, 'fresh', 3);
  spare.dispatch('load');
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
  assert.equal(frame.id, 'deck');
  const tail = batch(spare);
  assert.deepEqual(Array.from(tail.samples), [{ ...live, u: 0.7 }]);
  acknowledge(controller, ready, first.id);
  assert.equal(frame.id, 'deck');
  acknowledge(controller, ready, tail.id);
  assert.equal(spare.id, 'deck');
  assert.equal(rendered[0].documentToken, 'fresh');
  assert.deepEqual(outcomes, ['promoted']);

  const next = state({ page: 2, sessionRevision: 2 });
  controller.update(next);
  controller.replayPointer({ ...live, page: 2 });
  controller.message(renderedMessage(ready, next));
  assert.deepEqual(Array.from(batch(spare).samples), [other, { ...live, page: 2 }]);
  const deferred = batch(spare);
  controller.replayPointer(other);
  assert.equal(batch(spare), deferred);
  acknowledge(controller, ready, deferred.id);
  const deferredTail = batch(spare);
  assert.deepEqual(Array.from(deferredTail.samples), [other]);
  assert.deepEqual(outcomes, ['promoted']);
  acknowledge(controller, ready, deferredTail.id);
  assert.deepEqual(outcomes, ['promoted', 'completed']);
  assert.equal(controller.stats.swaps, 1);
});

for (const reason of ['turning forwarding OFF', 'turning resync OFF', 'leaving both ON']) {
  test(`standby document promotion after ${reason} during replay`, async () => {
    const { controller, frame, initial, rendered, timers } = resyncFixture();
    const receiver = new ForwardReceiver({
      resync: (scope, samples) => controller.resync(scope, samples),
      cancelResync: (scope) => controller.discardResync(scope),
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
    assert.equal(await sender.resync(request(initial), [pointerSample], initial), 'sent');
    const spare = controller.standby.frame;
    const ready = pointerReady(spare, initial, 'fresh', 3);
    spare.dispatch('load');
    controller.message(ready);
    controller.message(renderedMessage(ready, initial));
    const { id } = batch(spare);
    assert.equal(controller.active.frame, frame);

    if (reason !== 'leaving both ON') sender.cancelResync(request(initial));
    if (reason === 'turning forwarding OFF') sender.reset(initial);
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
      assert.equal(spare.messages.at(-1)[0].nativePointerReplayCancel, id);
      if (reason === 'turning resync OFF') {
        sender.sample(pointerSample, initial);
        assert.equal(frame.messages.at(-1)[0].nativePointerReplay.kind, 'move');
      } else assert.equal(frame.messages.at(-1)[0].nativePointerReplay.kind, 'reset');
    }
  });
}

test('an acknowledgement from a previous page cannot promote the standby frame', () => {
  const { controller, frame, initial } = resyncFixture();
  const other = { ...pointerSample, page: 2 };
  controller.resync(request(initial), [pointerSample, other]);
  const spare = controller.standby.frame;
  const ready = pointerReady(spare, initial, 'fresh', 3);
  spare.dispatch('load');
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
    const { controller, frame, initial, timers, errors, outcomes } = resyncFixture();
    controller.resync(request(initial), []);
    const spare = controller.standby.frame;
    const ready = pointerReady(spare, initial, 'fresh', reason === 'older bridge' ? 1 : 3);
    spare.dispatch('load');
    controller.replayPointer(pointerSample);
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
    assert.deepEqual(outcomes, [
      reason === 'prepare' ? 'cancelled' : reason === 'older bridge' ? 'unsupported' : 'failed',
    ]);
    if (reason !== 'prepare')
      assert.equal(frame.messages.at(-1)[0].nativePointerReplay, pointerSample);
    controller.replayPointer(pointerSample);
    assert.equal(frame.messages.at(-1)[0].nativePointerReplay, pointerSample);
  });
}

test('a protocol 1 active bridge still forwards but never starts a resync', () => {
  const { controller, frame } = createController();
  const initial = state();
  controller.update(initial);
  const ready = pointerReady(frame, initial, 'old');
  frame.dispatch('load');
  controller.message(ready);
  controller.message(renderedMessage(ready, initial));
  assert.equal(controller.pointerSupported(), true);
  assert.equal(controller.resyncSupported(), false);
  controller.resync(request(initial), [pointerSample]);
  assert.equal(controller.standby, null);
});

function observeLifecycle(controller) {
  const statuses = [];
  const invalidations = [];
  controller.callbacks.onStatus = (status) => statuses.push({ ...status });
  controller.callbacks.onInvalidated = (role) => invalidations.push(role);
  return { statuses, invalidations };
}

test('a hidden audience defers loading and renders the latest Rust state when shown', () => {
  const { controller, frame, timers, advance } = createController({
    role: 'audience',
    visible: false,
  });
  const { statuses } = observeLifecycle(controller);
  controller.update(state());
  advance(20_000);
  const latest = state({ page: 2, clickIndex: 1, sessionRevision: 2, blackout: true });
  controller.update(latest);
  assert.equal(frame.src, '');
  assert.equal(controller.standby, null);
  assert.equal(timers.size, 0);
  assert.deepEqual(statuses, []);

  controller.setAudienceVisible(true);
  assert.equal(new URL(frame.src).pathname, '/course/topic-one/2');
  const src = frame.src;
  controller.setAudienceVisible(true);
  assert.equal(frame.src, src, 'duplicate observations do not reload');
  const ready = pointerReady(frame, latest, 'shown');
  frame.dispatch('load');
  controller.message(ready);
  assert.equal(frame.messages.at(-1)[0].nativeState.blackout, true);
  controller.message(renderedMessage(ready, latest));
  assert.equal(controller.pointerSupported(), true);
  assert.deepEqual(
    statuses.map(({ phase }) => phase),
    ['loading', 'ready'],
  );
});

for (const standby of [false, true]) {
  test(`hiding cancels an unfinished ${standby ? 'standby' : 'active'} audience render`, () => {
    const { controller, frame, timers, advance } = createController({ role: 'audience' });
    const initial = state();
    controller.update(initial);
    if (standby) {
      const ready = pointerReady(frame, initial, 'confirmed');
      frame.dispatch('load');
      controller.message(ready);
      controller.message(renderedMessage(ready, initial));
      controller.update(state({ deckId: 'other', sessionRevision: 2 }));
    }
    const target = standby ? controller.standby : controller.active;
    const previous = target.desired;
    const old = pointerReady(target.frame, previous, 'unfinished');
    const timeout = timers.get(target.timer);
    const { statuses } = observeLifecycle(controller);
    controller.setAudienceVisible(false);
    assert.equal(target.frame.src, '');
    assert.equal(timers.size, 0);
    if (standby) assert.equal(controller.active.renderConfirmed, true);
    advance(20_000);
    timeout.callback();
    controller.message(old);
    const latest = { ...previous, page: 2, clickIndex: 1, sessionRevision: 3 };
    controller.update(latest);
    controller.setAudienceVisible(true);
    const next = standby ? controller.standby : controller.active;
    timeout.callback();
    controller.message(old);
    const ready = pointerReady(next.frame, latest, 'visible');
    next.frame.dispatch('load');
    controller.message(ready);
    controller.message(renderedMessage(ready, latest));
    assert.equal(controller.active.frame, next.frame);
    assert.deepEqual(
      statuses.map(({ phase }) => phase),
      ['loading', 'ready'],
    );
  });
}

for (const failure of ['bridge failure', 'timeout']) {
  test(`an audience ${failure} while visible still requires explicit retry after hide/show`, () => {
    const { controller, frame, timers, advance } = createController({ role: 'audience' });
    const initial = state();
    controller.update(initial);
    const src = frame.src;
    if (failure === 'timeout') {
      advance(15_000);
      timers.get(controller.active.timer).callback();
    } else {
      failFrom(controller, frame, 'broken', new URL(src).searchParams.get('nativeMount'));
    }
    const { statuses } = observeLifecycle(controller);
    controller.setAudienceVisible(false);
    controller.setAudienceVisible(true);
    assert.equal(frame.src, src);
    assert.equal(controller.active.attempt.phase, 'failed');
    assert.deepEqual(statuses, []);

    controller.setAudienceVisible(false);
    controller.retry();
    assert.equal(frame.src, '', 'an explicit hidden retry is also deferred');
    assert.equal(timers.size, 0);
    controller.setAudienceVisible(true);
    assert.notEqual(frame.src, src);
    assert.equal(statuses.at(-1).phase, 'loading');
  });
}

for (const order of ['load-first', 'ready-first']) {
  test(`same-revision reload handles ${order} and gates operations until rendered`, () => {
    const { controller, frame } = createController({ role: 'audience' });
    const { statuses, invalidations } = observeLifecycle(controller);
    const initial = state({ blackout: true });
    const operations = [];
    controller.callbacks.onInput = (input) => operations.push(input);
    controller.callbacks.onPointer = (pointer) => operations.push(pointer);
    controller.update(initial);
    const old = pointerReady(frame, initial, 'old', 3);
    frame.dispatch('load');
    controller.message(old);
    controller.message(renderedMessage(old, initial));
    assert.equal(frame.classes.has('native-frame-unconfirmed'), false);
    assert.equal(frame.attrs.get('data-frame-state'), 'ready');
    const oldGeneration = controller.active.generation;
    const fresh = pointerReady(frame, initial, 'fresh', 3);
    const oldMount = new URL(frame.src).searchParams.get('nativeMount');
    const count = frame.messages.length;

    if (order === 'load-first') frame.dispatch('load');
    else controller.message(fresh);
    const recoveringGeneration = controller.active.generation;
    assert.ok(recoveringGeneration > oldGeneration);
    assert.equal(controller.pointerSupported(), false);
    assert.equal(frame.classes.has('native-frame-unconfirmed'), true);
    assert.equal(frame.attrs.get('data-frame-state'), 'loading');
    assert.equal(frame.messages.length, count);
    assert.deepEqual(invalidations, ['audience']);
    controller.message(old);
    controller.message(renderedMessage(old, initial));
    controller.message({ ...old, data: { nativeInput: 'next', documentToken: 'old' } });
    controller.message({
      ...old,
      data: { nativePointer: pointerSample, documentToken: 'old' },
    });
    assert.deepEqual(operations, []);
    assert.equal(controller.stats.acknowledgements, 1);

    if (order === 'load-first') controller.message(fresh);
    else frame.dispatch('load');
    assert.equal(controller.active.generation, recoveringGeneration);
    assert.equal(frame.messages.length, count + 1);
    controller.message(fresh);
    assert.equal(frame.messages.length, count + 1);
    controller.replayPointer(pointerSample);
    controller.message({
      ...fresh,
      data: { nativePointer: pointerSample, documentToken: 'fresh' },
    });
    assert.deepEqual(operations, []);
    assert.equal(frame.messages.length, count + 1);

    controller.message(renderedMessage(fresh, initial));
    assert.equal(frame.classes.has('native-frame-unconfirmed'), false);
    assert.equal(controller.pointerSupported(), true);
    assert.equal(controller.latest.blackout, true);
    assert.equal(new URL(frame.src).searchParams.get('nativeMount'), oldMount);
    assert.deepEqual(
      statuses.map(({ phase }) => phase),
      ['loading', 'ready', 'loading', 'ready'],
    );
    assert.equal(statuses[2].attemptId, statuses[3].attemptId);
    assert.ok(statuses[2].attemptId > statuses[0].attemptId);
  });
}

for (const hasReady of [false, true]) {
  test(`reload expires at 15 seconds with ${hasReady ? 'ready only' : 'no ready'} and retries explicitly`, () => {
    const { controller, frame, timers, advance } = createController({
      decks: [playbackDeck],
      role: 'audience',
    });
    const { statuses } = observeLifecycle(controller);
    const initial = state();
    controller.update(initial);
    frame.dispatch('load');
    const old = pointerReady(frame, initial, 'old');
    controller.message(old);
    controller.message(renderedMessage(old, initial));

    const updated = state({ sessionRevision: 2 });
    controller.update(updated);
    const updateTimer = timers.get(controller.active.timer);
    advance(6_000);
    frame.dispatch('load');
    const initialTimer = timers.get(controller.active.timer);
    assert.equal(initialTimer.deadline - updateTimer.deadline, 6_000);
    updateTimer.callback();
    assert.equal(statuses.at(-1).phase, 'loading');
    advance(8_000);
    frame.dispatch('load');
    const currentTimer = timers.get(controller.active.timer);
    assert.equal(currentTimer.delay, 7_000);
    assert.equal(currentTimer.deadline, initialTimer.deadline);
    initialTimer.callback();
    assert.equal(statuses.at(-1).phase, 'loading');
    const fresh = pointerReady(frame, updated, 'fresh');
    if (hasReady) controller.message(fresh);
    advance(6_999);
    const latest = state({ page: 2, clickIndex: 1, sessionRevision: 3, blackout: true });
    controller.update(latest);
    if (hasReady) controller.message(fresh);
    assert.equal(timers.get(controller.active.timer), currentTimer);
    advance(1);
    const failedSrc = frame.src;
    if (hasReady) controller.message(renderedMessage(fresh, latest));
    else currentTimer.callback();
    const failed = statuses.at(-1);
    assert.equal(failed.phase, 'failed');
    assert.equal(failed.sessionRevision, latest.sessionRevision);
    assert.equal(frame.classes.has('native-frame-unconfirmed'), true);
    assert.equal(frame.attrs.get('data-frame-state'), 'failed');
    assert.equal(controller.stats.acknowledgements, 1);
    controller.update(latest);
    frame.dispatch('load');
    controller.message(fresh);
    assert.equal(frame.src, failedSrc, 'failure does not start another navigation');
    assert.equal(statuses.at(-1), failed);

    controller.retry();
    const retryUrl = new URL(frame.src);
    assert.notEqual(
      retryUrl.searchParams.get('nativeMount'),
      new URL(failedSrc).searchParams.get('nativeMount'),
    );
    assert.equal(retryUrl.pathname, '/course/topic-one/2');
    assert.equal(retryUrl.searchParams.get('clicks'), '1');
    assert.equal(retryUrl.searchParams.get('revision'), 'revision-A');
    assert.equal(controller.latest.blackout, true);
    assert.equal(statuses.at(-1).phase, 'loading');
    assert.equal(frame.attrs.get('data-frame-state'), 'loading');
    assert.ok(statuses.at(-1).attemptId > failed.attemptId);
    currentTimer.callback();
    controller.message(fresh);
    frame.dispatch('load');
    const retried = pointerReady(frame, latest, 'retried');
    controller.message(retried);
    controller.message(renderedMessage(retried, latest));
    assert.equal(statuses.at(-1).phase, 'ready');
    assert.equal(frame.classes.has('native-frame-unconfirmed'), false);
  });
}

test('a new ready without load retires the old document and keeps the attempt bounded', () => {
  const { controller, frame, initial, timers, rendered } = resyncFixture();
  const { statuses, invalidations } = observeLifecycle(controller);
  const fresh = pointerReady(frame, initial, 'fresh', 3);
  const count = frame.messages.length;
  controller.message(fresh);
  controller.message(renderedMessage(fresh, initial));
  assert.equal(controller.pointerSupported(), false);
  assert.equal(frame.messages.length, count);
  assert.deepEqual(rendered, []);
  assert.deepEqual(invalidations, ['presenter']);
  timers.get(controller.active.timer).callback();
  assert.deepEqual(
    statuses.map(({ phase }) => phase),
    ['loading', 'failed'],
  );
});

function failFrom(controller, frame, documentToken, mount) {
  controller.message({
    source: frame.contentWindow,
    origin: 'https://slides.example.test',
    data: { nativeFailure: { documentToken, mount, message: 'fixture failure' } },
  });
}

test('failure matches the current token even when the mount is null or different', () => {
  for (const suppliedMount of ['current', null, 'different']) {
    const { controller, frame, initial } = resyncFixture();
    const { statuses } = observeLifecycle(controller);
    const mount = new URL(frame.src).searchParams.get('nativeMount');
    failFrom(controller, frame, 'unrelated', mount);
    assert.equal(controller.pointerSupported(), true);
    assert.deepEqual(statuses, []);
    failFrom(controller, frame, 'old', suppliedMount === 'current' ? mount : suppliedMount);
    assert.equal(controller.pointerSupported(), false);
    assert.equal(statuses.at(-1).phase, 'failed');
    assert.equal(controller.latest.sessionRevision, initial.sessionRevision);
  }
});

test('startup failure falls back to matching mount only before ready and rejects retired tokens', () => {
  const { controller, frame, initial } = resyncFixture();
  const { statuses } = observeLifecycle(controller);
  const mount = new URL(frame.src).searchParams.get('nativeMount');
  frame.dispatch('load');
  failFrom(controller, frame, 'old', mount);
  failFrom(controller, frame, 'pending-document', 'different');
  assert.equal(statuses.at(-1).phase, 'loading');
  const fresh = pointerReady(frame, initial, 'fresh');
  controller.message(fresh);
  controller.message(renderedMessage(fresh, initial));
  controller.message(pointerReady(frame, initial, 'candidate'));
  failFrom(controller, frame, 'old', mount);
  failFrom(controller, frame, 'fresh', mount);
  failFrom(controller, frame, 'unrelated', mount);
  assert.equal(statuses.at(-1).phase, 'loading');
  failFrom(controller, frame, 'candidate', null);
  assert.equal(statuses.at(-1).phase, 'failed');
  controller.retry();
  const retryMount = new URL(frame.src).searchParams.get('nativeMount');
  failFrom(controller, frame, 'old', retryMount);
  failFrom(controller, frame, 'startup-error', mount);
  assert.equal(statuses.at(-1).phase, 'loading');
  failFrom(controller, frame, 'startup-error', retryMount);
  assert.equal(statuses.at(-1).phase, 'failed');
});

test('blank and cancelled loads leave the current document and timer untouched', async () => {
  const { controller, frame, initial, timers } = resyncFixture();
  const { statuses, invalidations } = observeLifecycle(controller);
  const src = frame.src;
  const generation = controller.active.generation;
  frame.removeAttribute('src');
  frame.dispatch('load');
  frame.src = 'about:blank';
  frame.dispatch('load');
  frame.src = src;
  frame.contentWindow.location.href = 'about:blank';
  frame.dispatch('load');
  assert.equal(controller.active.generation, generation);
  assert.equal(controller.pointerSupported(), true);

  const preparation = controller.prepare(state({ deckId: 'other', sessionRevision: 2 }));
  const oldTimer = timers.get(controller.standby.timer);
  controller.discardPreparation();
  assert.equal(await preparation, 'cancelled');
  controller.standby.frame.dispatch('load');
  oldTimer.callback();
  assert.equal(timers.size, 0);
  assert.deepEqual(statuses, []);
  assert.deepEqual(invalidations, []);
  assert.equal(controller.active.desired.sessionRevision, initial.sessionRevision);
});

test('a load after preparation rendered invalidates the candidate before commit', async () => {
  const { controller, frame } = resyncFixture();
  const candidate = state({ deckId: 'other', sessionRevision: 2 });
  const preparing = controller.prepare(candidate);
  const spare = controller.standby.frame;
  spare.dispatch('load');
  const ready = pointerReady(spare, candidate, 'prepared');
  controller.message(ready);
  controller.message(renderedMessage(ready, candidate));
  assert.equal(await preparing, 'ready');
  spare.dispatch('load');
  const oldMount = new URL(spare.src).searchParams.get('nativeMount');
  controller.update(candidate);
  assert.equal(controller.active.frame, frame);
  assert.notEqual(new URL(spare.src).searchParams.get('nativeMount'), oldMount);
});

test('a failed normal standby holds its attempt until explicitly retried', () => {
  const { controller, frame, timers } = resyncFixture();
  const { statuses } = observeLifecycle(controller);
  const newDeck = state({ deckId: 'other', sessionRevision: 2 });
  controller.update(newDeck);
  const spare = controller.standby.frame;
  spare.dispatch('load');
  const oldSrc = spare.src;
  timers.get(controller.standby.timer).callback();
  assert.equal(controller.active.frame, frame);
  const failed = statuses.at(-1);
  assert.equal(failed.phase, 'failed');

  const latest = { ...newDeck, page: 2, sessionRevision: 3 };
  controller.update(latest);
  assert.equal(spare.src, oldSrc);
  assert.equal(statuses.at(-1).phase, 'failed');
  assert.equal(statuses.at(-1).sessionRevision, 3);
  assert.equal(statuses.at(-1).attemptId, failed.attemptId);
  controller.retry();
  assert.notEqual(spare.src, oldSrc);
  const retry = pointerReady(spare, latest, 'retry');
  controller.message(retry);
  spare.dispatch('load');
  controller.message(renderedMessage(retry, latest));
  assert.equal(controller.active.frame, spare);
  assert.equal(statuses.at(-1).phase, 'ready');
  assert.equal(statuses.at(-1).attemptId, failed.attemptId + 1);
});

for (const delayed of ['navigation timeout', 'replay timeout']) {
  test(`discarded ${delayed} and replay cannot affect a replacement resync or its promotion`, () => {
    const { controller, frame, initial, timers, rendered } = resyncFixture();
    controller.resync(request(initial), [pointerSample]);
    const spare = controller.standby.frame;
    const ready = pointerReady(spare, initial, 'discarded', 3);
    const oldLoad = timers.get(controller.standby.timer);
    let oldReplay;
    if (delayed === 'replay timeout') {
      spare.dispatch('load');
      controller.message(ready);
      controller.message(renderedMessage(ready, initial));
      oldReplay = batch(spare);
    }
    const oldTimeout = oldReplay ? [...timers.values()][0] : oldLoad;
    controller.discardResync();
    controller.resync(request(initial, 2), [pointerSample]);
    const newLoad = timers.get(controller.standby.timer);
    oldTimeout.callback();
    if (oldReplay) acknowledge(controller, ready, oldReplay.id, 'discarded');
    assert.equal(timers.get(controller.standby.timer), newLoad);
    spare.dispatch('load');
    const replacement = pointerReady(spare, initial, 'replacement', 3);
    controller.message(replacement);
    controller.message(renderedMessage(replacement, initial));
    const newReplay = batch(spare);
    const currentTimeout = [...timers.values()][0];
    oldTimeout.callback();
    if (oldReplay) acknowledge(controller, ready, oldReplay.id, 'discarded');
    assert.equal(controller.active.frame, frame);
    acknowledge(controller, replacement, newReplay.id, 'replacement');
    assert.equal(controller.active.frame, spare);
    newLoad.callback();
    currentTimeout.callback();
    assert.deepEqual(
      rendered.map(({ documentToken }) => documentToken),
      ['replacement'],
    );
    assert.equal(controller.pointerSupported(), true);
  });
}

test('a reload after promotion fails deferred work and a fresh request replays the full history', () => {
  const { controller, initial, outcomes } = resyncFixture();
  const historical = { ...pointerSample, kind: 'click' };
  const deferred = { ...historical, page: 2 };
  controller.resync(request(initial), [historical, deferred]);
  const spare = controller.standby.frame;
  spare.dispatch('load');
  const ready = pointerReady(spare, initial, 'fresh', 3);
  controller.message(ready);
  controller.message(renderedMessage(ready, initial));
  acknowledge(controller, ready, batch(spare).id);
  assert.deepEqual(outcomes, ['promoted']);
  spare.dispatch('load');
  assert.deepEqual(outcomes, ['promoted', 'failed']);

  const reloaded = pointerReady(spare, initial, 'reloaded', 3);
  controller.message(reloaded);
  controller.message(renderedMessage(reloaded, initial));
  controller.resync(request(initial, 2), [historical, deferred]);
  const nextSpare = controller.standby.frame;
  nextSpare.dispatch('load');
  const retry = pointerReady(nextSpare, initial, 'retry', 3);
  controller.message(retry);
  controller.message(renderedMessage(retry, initial));
  assert.deepEqual(Array.from(batch(nextSpare).samples), [historical]);
  acknowledge(controller, retry, batch(nextSpare).id, 'retry');
  assert.deepEqual(outcomes, ['promoted', 'failed', 'promoted']);
});

test('the bridge must advertise both click-aware playback and trusted input', () => {
  const { controller, frame } = createController();
  const initial = state();
  controller.update(initial);
  assert.equal(controller.resyncSupported(), undefined);
  const ready = pointerReady(frame, initial, 'legacy', 3);
  delete ready.data.nativeBridgeReady.trustedInput;
  frame.dispatch('load');
  controller.message(ready);
  controller.message(renderedMessage(ready, initial));
  assert.equal(controller.pointerSupported(), true);
  assert.equal(controller.resyncSupported(), false);
});

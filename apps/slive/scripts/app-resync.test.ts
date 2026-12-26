import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const modules = {
  './settings':
    'export const mountAppearance = async () => ({}); export const mountSettings = () => ({ open: () => false });',
  './library':
    'export const mountLibrary = () => ({ update() {}, title: (id) => id, focus() {} });',
  './library-view': 'export const renderLibrary = () => {};',
  './presenter-view': `
    export const mountPresenterView = () => {};
    export const renderTime = () => {};
    export const renderPresenter = (view) => window.view = view;
  `,
  './forward-cursor': `
    export const mountForwardCursor = () => {};
    export const hideForwardCursor = () => {};
    export const showForwardCursor = () => {};
  `,
};
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/app.ts', import.meta.url))],
  bundle: true,
  write: false,
  plugins: [
    {
      name: 'stub-views',
      setup(builder) {
        builder.onResolve({ filter: /^\.\// }, ({ path }) =>
          Object.hasOwn(modules, path) ? { path, namespace: 'views' } : undefined,
        );
        builder.onLoad({ filter: /.*/, namespace: 'views' }, ({ path }) => ({
          contents: modules[path],
          loader: 'js',
        }));
      },
    },
  ],
});

const tick = () => new Promise(setImmediate);
const initial = {
  deckId: 'deck',
  revision: 'revision',
  sessionRevision: 1,
  page: 1,
  clickIndex: 0,
  blackout: false,
  timer: { startedAt: null, elapsedMs: 0 },
};
const committed = { ...initial, sessionRevision: 2 };
const audienceAttempt = {
  deckId: committed.deckId,
  revision: committed.revision,
  sessionRevision: committed.sessionRevision,
  role: 'audience',
  attemptId: 1,
};
const deckSwitch = {
  kind: 'pending',
  requestId: 1,
  deckId: 'deck',
  candidate: committed,
  requiredRoles: [],
};

async function startApp(role = 'presenter') {
  const commands = [];
  const subscriptions = new Map();
  const handlers = new Map();
  const timers = new Map();
  const attributes = new Map();
  const viewer = {
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name),
  };
  const notes = {
    addEventListener: (name, run) => handlers.set(`notes-${name}`, run),
  };
  let nextTimer = 0;
  let delivery = () => true;
  const window = {
    setTimeout: (run, delay) => (timers.set(++nextTimer, { run, delay }), nextTimer),
    clearTimeout: (id) => timers.delete(id),
    setInterval() {},
    addEventListener() {},
    NativeFrameController: class {
      constructor(_frame, callbacks) {
        this.callbacks = callbacks;
      }
      discardPreparation() {}
      discardResync() {}
      setAudienceVisible(visible) {
        this.visible = visible;
      }
      setPointerCapture(enabled) {
        this.capturing = enabled;
      }
      replayPointer() {}
      update(state) {
        if (this.state?.deckId !== state.deckId || this.state.revision !== state.revision)
          this.token = undefined;
        this.state = state;
      }
      pointerSupported() {
        return this.token !== undefined;
      }
      resyncSupported() {
        return this.token ? this.capable : undefined;
      }
      ready(token = 'presenter-doc', capable = true) {
        this.token = token;
        this.capable = capable;
        this.status('ready');
        this.callbacks.onRendered({ ...this.state, documentToken: token, url: 'fixture' });
      }
      status(phase, attemptId = 1) {
        this.callbacks.onStatus({ ...this.state, role, attemptId, phase });
      }
      invalidate() {
        this.token = undefined;
        this.callbacks.onInvalidated();
      }
      retry() {
        this.retries = (this.retries ?? 0) + 1;
      }
      reload() {
        this.reloads = (this.reloads ?? 0) + 1;
        this.invalidate();
      }
    },
    __TAURI__: {
      core: {
        invoke: async (command, args) => {
          commands.push({ command, args });
          switch (command) {
            case 'snapshot':
              return {
                session: initial,
                deckSwitch,
                decks: [
                  {
                    id: 'deck',
                    revision: committed.revision,
                    entry: '/deck/1',
                    clickTotals: [0, 1],
                    routing: { kind: 'legacy-history' },
                  },
                ],
                viewerOrigin: 'https://example.test',
                viewerBasePath: '/',
                playerSchemaVersion: 1,
                sourceOrigin: null,
                sourceBasePath: null,
                notesMode: 'sidecar',
                notesAvailable: true,
              };
            case 'slideshow_get':
              return { revision: 1, phase: 'confirmed', actual: { visible: true } };
            case 'settings_get':
              return { resyncOnResume: true };
            case 'pointer_resync':
              return 'samples' in args.input ? delivery(args.input) : true;
            case 'pointer_forward':
            case 'viewer_reload':
              return true;
            case 'read_notes':
              return { ...args, revision: 'notes', text: 'original', sourceChanged: false };
            case 'displays':
              return [];
            default:
              return undefined;
          }
        },
      },
      event: {
        listen: async (name, run) => {
          subscriptions.set(name, run);
        },
      },
    },
  };
  class Click {
    constructor(action, frameRole) {
      this.dataset = { action, frameRole };
    }
    closest() {
      return this;
    }
  }
  vm.runInNewContext(compiled.outputFiles[0].text, {
    URLSearchParams,
    location: { search: `?role=${role}` },
    Element: Click,
    document: {
      body: { classList: { add() {} } },
      getElementById: (id) => ({ viewer, blackout: {}, notes })[id] ?? null,
      querySelector: () => null,
      addEventListener: (name, run) => handlers.set(name, run),
    },
    console: { ...console, warn() {} },
    window,
  });
  await tick();
  const emit = (name, payload) => subscriptions.get(name)({ payload });
  const session = (patch) => emit('session', patch);
  session(committed);
  emit('deck-switch', { kind: 'idle', requestId: 1 });
  if (role === 'presenter') emit('frame-status', { ...audienceAttempt, phase: 'ready' });
  await tick();
  const poc = window.__nativePoc;
  assert.ok(poc);
  function pointer(sample = {}) {
    const { page, clickIndex } = poc.getState();
    poc.frames.callbacks.onPointer({
      page,
      clickIndex,
      kind: 'click',
      u: 0.5,
      v: 0.5,
      w: 960,
      h: 540,
      button: 0,
      buttons: 0,
      mods: 0,
      ...sample,
    });
  }
  const requests = () =>
    commands
      .filter(({ command, args }) => command === 'pointer_resync' && 'samples' in args.input)
      .map(({ args }) => args.input);
  const cancelled = () =>
    commands
      .filter(({ command, args }) => command === 'pointer_resync' && 'cancelResync' in args.input)
      .map(({ args }) => args.input.requestId);
  const result = ({ deckId, revision, documentToken, requestId }, result, patch) =>
    emit('pointer-resync-result', { deckId, revision, documentToken, requestId, result, ...patch });
  const click = async (action, frameRole) => {
    handlers.get('click')({ target: new Click(action, frameRole) });
    await tick();
  };
  return {
    commands,
    emit,
    session,
    poc,
    pointer,
    requests,
    cancelled,
    result,
    click,
    timers,
    attributes,
    editNote: async (value) => {
      await click('note-edit');
      handlers.get('notes-input')({ target: { value } });
    },
    view: () => window.view,
    setDelivery: (next) => {
      delivery = next;
    },
  };
}

test('audience loading and failure pause live sends and leave captured input available for resync', async () => {
  const app = await startApp();
  app.poc.frames.ready();
  const forwarded = () =>
    app.commands
      .filter(({ command }) => command === 'pointer_forward')
      .map(({ args }) => args.input.kind);
  const status = (attemptId, phase) =>
    app.emit('frame-status', { ...audienceAttempt, attemptId, phase });

  app.pointer({ kind: 'down', buttons: 1 });
  await tick();
  assert.deepEqual(forwarded(), ['down']);

  for (const [phase, sample] of [
    ['loading', { kind: 'move', button: -1, buttons: 1 }],
    ['failed', { kind: 'up' }],
  ]) {
    status(2, phase);
    assert.equal(app.poc.forwarding(), false);
    assert.equal(app.poc.frames.capturing, true);
    app.pointer(sample);
    await tick();
    assert.deepEqual(forwarded(), ['down']);
  }
  status(3, 'loading');
  status(3, 'ready');
  assert.equal(app.poc.forwarding(), true);
  app.pointer();
  await tick();
  assert.deepEqual(forwarded(), ['down', 'click']);
  assert.equal(app.requests().length, 0);
  assert.ok(!app.commands.some(({ command }) => command === 'viewer_retry'));

  app.poc.toggleForwarding();
  app.poc.toggleForwarding();
  await tick();
  const [request] = app.requests();
  assert.deepEqual(
    Array.from(request.samples, ({ kind }) => kind),
    ['down', 'move', 'up', 'click'],
  );
});

test('applySession keeps resync across position and blackout and only completion cleans the log', async () => {
  const app = await startApp();
  app.poc.frames.ready();
  app.poc.toggleForwarding();
  app.pointer();
  app.poc.toggleForwarding();
  await tick();
  const first = app.requests()[0];
  assert.equal(first.samples.length, 1);

  app.session({ ...committed, sessionRevision: 3, page: 2 });
  app.session({ ...committed, sessionRevision: 4, page: 2, clickIndex: 1 });
  app.session({ ...committed, sessionRevision: 5, page: 2, clickIndex: 1, blackout: true });
  app.result(first, 'failed', { documentToken: 'old' });
  app.result(first, 'failed', { requestId: first.requestId - 1 });
  assert.equal(app.view().resync.state, 'ok');
  assert.deepEqual(app.cancelled(), []);

  app.result(first, 'promoted');
  assert.equal(app.timers.size, 0);
  app.poc.toggleForwarding();
  app.poc.toggleForwarding();
  await tick();
  assert.deepEqual(app.cancelled(), [first.requestId]);
  const second = app.requests()[1];
  assert.ok(second.requestId > first.requestId);
  app.result(first, 'completed');
  app.pointer();
  app.result(second, 'completed');
  app.poc.toggleForwarding();
  app.poc.toggleForwarding();
  await tick();
  const third = app.requests()[2];
  assert.equal(third.samples.length, 2);
  app.result(third, 'completed');
  app.poc.toggleForwarding();
  app.poc.toggleForwarding();
  await tick();
  assert.equal(app.requests().length, 3);
});

test('watchdog failure, fresh retry, settings OFF and document changes preserve request isolation', async () => {
  const app = await startApp();
  assert.equal(app.view().resync.state, 'unknown');
  app.poc.frames.ready('legacy', false);
  assert.equal(app.view().resync.state, 'unsupported');
  app.pointer();
  await tick();
  assert.ok(app.commands.some(({ command }) => command === 'pointer_forward'));
  app.poc.frames.invalidate();
  app.poc.frames.ready();

  app.setDelivery(() => new Promise(() => {}));
  app.poc.toggleForwarding();
  app.pointer();
  app.poc.toggleForwarding();
  await tick();
  const first = app.requests()[0];
  assert.equal(app.view().resync.state, 'ok');
  const { run, delay } = [...app.timers.values()][0];
  assert.equal(delay, 25_000);
  run();
  assert.equal(app.view().resync.state, 'failed');

  // Release transport in a separate harness to exercise a result that arrives
  // before the invoke promise resolves.
  const fresh = await startApp();
  fresh.poc.frames.ready();
  let respond;
  fresh.setDelivery(
    () =>
      new Promise((resolve) => {
        respond = resolve;
      }),
  );
  fresh.poc.toggleForwarding();
  fresh.pointer();
  fresh.poc.toggleForwarding();
  await tick();
  const sent = fresh.requests()[0];
  fresh.result(sent, 'failed');
  respond(true);
  await fresh.click('retryResync');
  const retry = fresh.requests()[1];
  assert.ok(retry.requestId > sent.requestId);
  assert.equal(retry.samples.length, 1);
  fresh.result(retry, 'unsupported');
  assert.equal(fresh.view().resync.state, 'unsupported');
  respond(true);

  await fresh.poc.setResync(false);
  assert.equal(fresh.view().resync.state, 'off');
  await fresh.poc.setResync(true);
  assert.equal(fresh.view().resync.state, 'unsupported');
  fresh.poc.toggleForwarding();
  fresh.pointer();
  fresh.poc.toggleForwarding();
  await tick();
  assert.equal(fresh.requests().length, 2);
  fresh.poc.frames.invalidate();
  fresh.poc.frames.ready('reopened');
  fresh.poc.toggleForwarding();
  fresh.pointer();
  fresh.poc.toggleForwarding();
  await tick();
  const reopened = fresh.requests()[2];
  assert.equal(reopened.documentToken, 'reopened');
  assert.equal(reopened.samples.length, 1);
  fresh.session({ ...committed, deckId: 'new', revision: 'next', sessionRevision: 3 });
  fresh.result(reopened, 'failed');
  assert.equal(fresh.view().resync.state, 'unknown');
  respond(true);
  await tick();
  assert.ok(fresh.cancelled().includes(reopened.requestId));
  assert.equal(first.documentToken, 'presenter-doc');
});

test('audience rendering follows observed slideshow visibility and ignores stale observations', async () => {
  const audience = await startApp('audience');
  assert.equal(audience.poc.frames.visible, true);
  audience.emit('slideshow-state', { revision: 2, phase: 'hidden', actual: { visible: false } });
  assert.equal(audience.poc.frames.visible, false);
  audience.emit('slideshow-state', { revision: 3, phase: 'confirmed', actual: { visible: true } });
  assert.equal(audience.poc.frames.visible, true);
  audience.emit('slideshow-state', { revision: 2, phase: 'hidden', actual: { visible: false } });
  assert.equal(audience.poc.frames.visible, true);
});

test('frame statuses and retry are scoped by role and attempt and overflow reloads without writing notes', async () => {
  const presenter = await startApp();
  const audience = await startApp('audience');
  presenter.poc.frames.ready();
  const attempt = { deckId: 'deck', revision: 'revision', sessionRevision: 2, attemptId: 2 };
  presenter.emit('frame-status', { ...attempt, phase: 'failed', role: 'audience' });
  presenter.emit('frame-status', { ...attempt, attemptId: 1, phase: 'ready', role: 'audience' });
  assert.equal(presenter.view().frame.audience, 'failed');
  await presenter.click('retryFrame', 'audience');
  const retry = presenter.commands.find(({ command }) => command === 'viewer_retry');
  assert.deepEqual(JSON.parse(JSON.stringify(retry.args)), { role: 'audience', attempt });
  audience.poc.frames.status('failed', 2);
  audience.emit('frame-retry', { ...attempt, attemptId: 1 });
  assert.equal(audience.poc.frames.retries, undefined);
  audience.emit('frame-retry', retry.args.attempt);
  assert.equal(audience.poc.frames.retries, 1);

  presenter.poc.frames.status('failed', 2);
  assert.equal(presenter.attributes.get('data-frame-state'), 'failed');
  assert.equal(presenter.view().alert, null);
  await presenter.click('retryFrame', 'presenter');
  assert.equal(presenter.poc.frames.retries, 1);

  presenter.poc.toggleForwarding();
  for (let i = 0; i <= 20_000; i++) presenter.pointer();
  assert.equal(presenter.view().resync.state, 'overflow');
  await presenter.editNote('draft survives reload');
  assert.equal(Object.values(presenter.poc.getDrafts())[0].text, 'draft survives reload');
  await presenter.click('home');
  assert.equal(presenter.view().leave.intent, 'library');
  await presenter.click('reopenDeck');
  assert.equal(presenter.poc.frames.reloads, undefined);
  await presenter.click('leave-cancel');
  await presenter.click('reopenDeck');
  const reload = presenter.commands.find(({ command }) => command === 'viewer_reload');
  assert.ok(reload);
  audience.emit('frame-reload', reload.args);
  assert.equal(presenter.poc.frames.reloads, 1);
  assert.equal(audience.poc.frames.reloads, 1);
  assert.equal(presenter.view().resync.state, 'unknown');
  assert.equal(Object.values(presenter.poc.getDrafts())[0].text, 'draft survives reload');
  assert.ok(!presenter.commands.some(({ command }) => command === 'save_notes'));
});

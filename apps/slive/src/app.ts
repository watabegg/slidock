import { mountAppearance, mountSettings } from './settings';
import { mountLibrary } from './library';
import { renderLibrary } from './library-view';
import { mountPresenterView, renderPresenter, renderTime } from './presenter-view';
import { acceptsSwitch, initialDeckSwitch, nextPreview } from './deck-switch';
import { initialSlideshow, slideshowActions } from './slideshow';
import { initialWindowState, resizeEdge } from './window-state';
import {
  ForwardReceiver,
  ForwardSender,
  samePointerScope,
  sameResyncRequest,
} from './input-forward';
import { InputLog } from './input-log';
import { hideForwardCursor, mountForwardCursor, showForwardCursor } from './forward-cursor';
import { LeaveGuard } from './leave-guard';
import { NoteDrafts } from './note-drafts';
import type {
  DeckSwitch,
  FrameHealth,
  NextPreview,
  ResyncState,
  SlideshowState,
  UiError,
  UiErrorCode,
} from './contract';

const codes: ReadonlySet<string> = new Set<UiErrorCode>([
  'forbidden',
  'invalid_request',
  'busy',
  'unavailable',
  'note_missing',
  'note_read_failed',
  'note_invalid',
  'note_save_failed',
  'note_conflict',
  'note_metadata_failed',
  'deck_load_failed',
  'deck_timeout',
  'display_failed',
  'window_failed',
]);

function uiError(cause: unknown): UiError {
  if (
    cause &&
    typeof cause === 'object' &&
    'code' in cause &&
    typeof cause.code === 'string' &&
    codes.has(cause.code)
  )
    return { code: cause.code as UiErrorCode };
  console.error('Slive operation', cause);
  return { code: 'unavailable' };
}

async function mountApp(): Promise<void> {
  const role =
    new URLSearchParams(location.search).get('role') === 'audience' ? 'audience' : 'presenter';
  const presenter = role === 'presenter';
  document.body.classList.add(role);
  let homeOpen = presenter;
  let forwardOn = true;
  let forwardDocument: string | undefined;
  let resyncOnResume = false;
  let resyncRequestId = Date.now() * 1000;
  let resyncIssue: 'failed' | 'unsupported' | undefined;
  let resync:
    | {
        request: NativeResyncRequest;
        version: number;
        watchdog: number | undefined;
      }
    | undefined;
  const frameStatuses: Partial<Record<NativeFrameRole, NativeFrameStatus>> = {};
  const futureAudienceStatuses = new Map<number, NativeFrameStatus>();
  const inputLog = presenter ? new InputLog() : undefined;

  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const rendered = new Map<string, NativeRenderedReport>();
  const el = <T extends HTMLElement = HTMLElement>(id: string) =>
    document.getElementById(id) as T | null;
  let state: NativeSession;
  let switchState = initialDeckSwitch;
  let dismissedSwitch: number | null = null;
  let sequence = Date.now() * 1000;
  let opened = false;
  let alert: UiError | null = null;
  let slideshow = initialSlideshow;
  let windowState = initialWindowState;
  let windowEventCount = 0;
  let displays: NativeDisplay[] = [];
  let previewRevision = -1;
  let previewDeck = '';
  let preview: NextPreview = { kind: 'end' };
  let library: ReturnType<typeof mountLibrary> | undefined;
  let settings: ReturnType<typeof mountSettings> | undefined;
  let frames: NativeFrameControllerInstance;
  let nextFrames: NativeFrameControllerInstance | undefined;
  let notes: NoteDrafts | undefined;
  let leave: LeaveGuard | undefined;
  let registry: NativeDeck[] = [];
  let notesMode: 'markdown' | 'sidecar' = 'markdown';
  let initialized = false;
  let closeRequested = false;
  const deckWaiters = new Set<() => void>();
  const deckFor = (deckId: string) => registry.find((deck) => deck.id === deckId);
  const title = (id: string) => library?.title(id) ?? id;
  const isReady = () => !!state && !!notes && !!leave;

  const forwardSender = presenter
    ? new ForwardSender(
        (input) => invoke('pointer_forward', { input }),
        (input) => invoke('pointer_resync', { input }),
      )
    : undefined;
  const viewer = el('viewer')!;
  const forwardReceiver = presenter
    ? undefined
    : new ForwardReceiver({
        replay: (sample) => frames.replayPointer(sample),
        resync: (request, samples) => frames.resync(request, samples),
        cancelResync: (request) => frames.discardResync(request),
        outcome: reportResync,
        show: showForwardCursor,
        hide: hideForwardCursor,
        viewport: () => ({ width: viewer.clientWidth, height: viewer.clientHeight }),
      });

  function canToggleForwarding(): boolean {
    return opened && !homeOpen && switchState.kind !== 'pending' && frames.pointerSupported();
  }

  function shouldCapture(): boolean {
    return (
      forwardOn &&
      slideshow.actual.visible === true &&
      canToggleForwarding() &&
      frameHealth('audience') === 'ok'
    );
  }

  function shouldRecord(): boolean {
    return (
      resyncOnResume &&
      opened &&
      switchState.kind !== 'pending' &&
      frames.pointerSupported() &&
      !inputLog?.overflow
    );
  }

  function matchesDeck(scope: Pick<NativeSession, 'deckId' | 'revision'>): boolean {
    return state?.deckId === scope.deckId && state.revision === scope.revision;
  }

  function matchesAttempt(attempt: NativeFrameAttempt): boolean {
    return matchesDeck(attempt) && state.sessionRevision === attempt.sessionRevision;
  }

  function acceptStatus(status: NativeFrameStatus): void {
    if (status.role === 'audience' && (!state || status.sessionRevision > state.sessionRevision)) {
      const queued = futureAudienceStatuses.get(status.sessionRevision);
      if (!queued || newerStatus(status, queued))
        futureAudienceStatuses.set(status.sessionRevision, status);
      return;
    }
    if (!matchesAttempt(status)) return;
    const previous = frameStatuses[status.role];
    if (previous && !newerStatus(status, previous)) return;
    frameStatuses[status.role] = status;
    if (
      status.role === 'audience' &&
      status.phase !== 'ready' &&
      previous?.phase === 'ready' &&
      matchesDeck(previous)
    ) {
      if (inputLog?.complete) inputLog.dirty = true;
      forwardSender?.reset();
    }
    if (presenter && status.role === 'presenter') {
      if (status.phase === 'ready') viewer.removeAttribute('data-frame-state');
      else viewer.setAttribute('data-frame-state', status.phase);
    }
    draw();
  }

  function newerStatus(next: NativeFrameStatus, previous: NativeFrameStatus): boolean {
    const phaseOrder = { loading: 0, ready: 1, failed: 2 };
    if (next.attemptId !== previous.attemptId) return next.attemptId > previous.attemptId;
    if (next.sessionRevision !== previous.sessionRevision)
      return next.sessionRevision > previous.sessionRevision;
    return phaseOrder[next.phase] > phaseOrder[previous.phase];
  }

  function attemptOf(status: NativeFrameStatus): NativeFrameAttempt {
    const { deckId, revision, sessionRevision, attemptId } = status;
    return { deckId, revision, sessionRevision, attemptId };
  }

  function frameHealth(role: NativeFrameRole): FrameHealth {
    const status = frameStatuses[role];
    if (!opened) return 'ok';
    if (!status || !matchesDeck(status)) return 'loading';
    return status.phase === 'ready' ? 'ok' : status.phase;
  }

  function reportResync(input: NativePointerResyncOutcome): void {
    void invoke('pointer_resync_result', { input }).catch(console.error);
  }

  function interruptLog(forwarded: boolean): boolean {
    if (inputLog?.interrupt(forwarded) !== 'overflowed') return false;
    cancelResync();
    return true;
  }

  function resetInteraction(previous = state): void {
    if (forwardSender) {
      interruptLog(!resync && shouldCapture());
      frames.setPointerCapture(false);
      forwardSender.reset(
        opened && slideshow.actual.visible === true && frameHealth('audience') === 'ok'
          ? state
          : undefined,
      );
    } else if (previous) forwardReceiver?.reset(previous);
  }

  function finishResync(): void {
    if (resync?.watchdog !== undefined) window.clearTimeout(resync.watchdog);
    resync = undefined;
  }

  function cancelResync(): void {
    if (!resync) return;
    const { request } = resync;
    finishResync();
    forwardSender?.cancelResync(request);
  }

  function invalidateDocument(): void {
    if (presenter) {
      cancelResync();
      resetInteraction();
      resyncIssue = undefined;
      forwardDocument = undefined;
      inputLog?.clear();
    } else if (state) forwardReceiver?.invalidate(state, 'failed');
  }

  function toggleForwarding(): void {
    if (!canToggleForwarding()) return;
    forwardOn = !forwardOn;
    if (!forwardOn) {
      cancelResync();
      resetInteraction();
    } else if (inputLog?.dirty) {
      startResync();
    }
    draw();
  }

  async function setResync(enabled: boolean): Promise<void> {
    await invoke('settings_resync', { enabled });
    if (enabled === resyncOnResume) return;
    resyncOnResume = enabled;
    if (!enabled) {
      cancelResync();
      inputLog?.clear();
      if (resyncIssue === 'failed') resyncIssue = undefined;
    }
    draw();
  }

  function resyncState(): ResyncState {
    if (!resyncOnResume) return 'off';
    if (inputLog?.overflow) return 'overflow';
    const supported = frames.resyncSupported();
    if (supported === undefined) return 'unknown';
    if (!supported || resyncIssue === 'unsupported') return 'unsupported';
    return resyncIssue ?? 'ok';
  }

  function receiveResync(outcome: NativePointerResyncOutcome): void {
    if (!resync || !matchesDeck(outcome) || !sameResyncRequest(resync.request, outcome)) return;
    if (outcome.result === 'promoted') {
      if (resync.watchdog !== undefined) window.clearTimeout(resync.watchdog);
      resync.watchdog = undefined;
      return;
    }
    if (outcome.result === 'completed') inputLog?.confirm(resync.version);
    if (outcome.result === 'failed' || outcome.result === 'unsupported')
      resyncIssue = outcome.result;
    if (outcome.result === 'failed') cancelResync();
    else finishResync();
    draw();
  }

  function startResync(): void {
    if (
      !resyncOnResume ||
      !forwardDocument ||
      !forwardSender ||
      !inputLog?.complete ||
      inputLog.overflow ||
      !shouldCapture() ||
      frames.resyncSupported() !== true ||
      resyncIssue === 'unsupported'
    )
      return;
    cancelResync();
    resyncIssue = undefined;
    if (interruptLog(false)) {
      draw();
      return;
    }
    const request = {
      requestId: ++resyncRequestId,
      documentToken: forwardDocument,
      deckId: state.deckId,
      revision: state.revision,
    };
    const failed = () => {
      if (resync?.request !== request || resync.watchdog === undefined) return;
      cancelResync();
      resyncIssue = 'failed';
      draw();
    };
    inputLog.dirty = true;
    resync = {
      request,
      version: inputLog.snapshotVersion(),
      // The standby render and replay each have their own deadline.
      watchdog: window.setTimeout(failed, 25_000),
    };
    void forwardSender.resync(request, inputLog.snapshot(), state).then((delivery) => {
      if (delivery !== 'sent') failed();
    });
  }

  function retryFrame(button: HTMLButtonElement): void | Promise<void> {
    const role = button.dataset.frameRole;
    if (role !== 'presenter' && role !== 'audience') return;
    const status = frameStatuses[role];
    if (status?.phase !== 'failed' || !matchesAttempt(status)) return;
    if (role === 'presenter') frames.retry();
    else return invoke('viewer_retry', { role, attempt: attemptOf(status) });
  }

  async function reopenDeck(): Promise<void> {
    if (!opened || !inputLog?.overflow || shortcutsBlocked() || switchState.kind === 'pending')
      return;
    const scope = { deckId: state.deckId, revision: state.revision };
    if ((await invoke('viewer_reload', scope)) && matchesDeck(scope)) frames.reload();
  }

  function draw(): void {
    if (!presenter || !isReady()) return;
    const record = shouldRecord();
    if (!record) interruptLog(false);
    frames.setPointerCapture(shouldCapture() || record);
    const supported = frames.pointerSupported();
    const currentSwitch = switchState;
    const pending = currentSwitch.kind === 'pending';
    const totals = deckFor(state.deckId)?.clickTotals ?? [];
    const clickTotal = totals[state.page - 1] ?? 0;
    const note = notes!.state;
    const can = slideshowActions(slideshow, opened, pending, displays.length);
    library?.update(opened ? state.deckId : null, pending ? currentSwitch.deckId : null);
    renderPresenter({
      screen: homeOpen ? 'library' : 'presenter',
      window: windowState,
      deck: opened ? { id: state.deckId, title: title(state.deckId) } : null,
      switching: pending
        ? { kind: 'pending', targetTitle: title(currentSwitch.deckId) }
        : currentSwitch.kind === 'failed' && currentSwitch.requestId !== dismissedSwitch
          ? { kind: 'failed', targetTitle: title(currentSwitch.deckId), error: currentSwitch.error }
          : { kind: 'idle' },
      alert,
      frame: { presenter: frameHealth('presenter'), audience: frameHealth('audience') },
      resync: { state: resyncState() },
      page: state.page,
      pages: totals.length,
      clickIndex: state.clickIndex,
      clickTotal,
      next: preview,
      timerRunning: state.timer.startedAt !== null,
      blackout: slideshow.actual.visible === true && state.blackout,
      slideshow,
      displays,
      can: {
        ...can,
        previous: opened && !pending && (state.page > 1 || state.clickIndex > 0),
        next: opened && !pending && (state.page < totals.length || state.clickIndex < clickTotal),
        timer: opened && !pending,
        editNote: note.kind === 'read' && !pending,
        forwarding: canToggleForwarding(),
      },
      forwarding: { on: forwardOn, supported },
      note,
      drafts: notes!.summaries(state.deckId, state.page),
      leave: leave!.state,
      notesMode,
    });
  }

  function fail(cause: unknown): void {
    alert = uiError(cause);
    draw();
  }

  function syncPreview(): void {
    if (!presenter || homeOpen || !opened) return;
    const next = nextPreview(state, deckFor(state.deckId)?.clickTotals ?? []);
    if (
      previewDeck === state.deckId &&
      preview.kind === next.kind &&
      (next.kind === 'end' ||
        (preview.kind !== 'end' &&
          preview.page === next.page &&
          preview.clickIndex === next.clickIndex))
    )
      return;
    preview = next;
    previewDeck = state.deckId;
    previewRevision = state.sessionRevision;
    if (preview.kind !== 'end')
      nextFrames?.update({ ...state, page: preview.page, clickIndex: preview.clickIndex });
  }

  function updateTime(): void {
    if (!presenter || !state) return;
    const now = new Date();
    const pad = (number: number) => String(number).padStart(2, '0');
    const elapsed =
      state.timer.elapsedMs +
      (state.timer.startedAt === null ? 0 : Math.max(0, now.getTime() - state.timer.startedAt));
    const seconds = Math.floor(elapsed / 1000);
    renderTime(
      `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`,
      `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    );
  }

  function matchesCandidate(
    next: NativeSession,
    pending: Extract<DeckSwitch, { kind: 'pending' }>,
  ): boolean {
    const candidate = pending.candidate;
    return (
      next.sessionRevision === candidate.sessionRevision &&
      next.deckId === candidate.deckId &&
      next.revision === candidate.revision &&
      next.page === candidate.page &&
      next.clickIndex === candidate.clickIndex &&
      next.blackout === candidate.blackout &&
      next.timer.elapsedMs === candidate.timer.elapsedMs &&
      next.timer.startedAt === candidate.timer.startedAt
    );
  }

  function showHome(open: boolean): void {
    if (open && !homeOpen) resetInteraction();
    homeOpen = open;
    if (!open) syncPreview();
    draw();
    if (open) library?.focus(opened ? state.deckId : null);
    else el('home-button')?.focus();
  }

  function applySession(next: NativeSession): void {
    if (state && next.sessionRevision <= state.sessionRevision) return;
    const pending = switchState.kind === 'pending' ? switchState : null;
    const committed = pending !== null && matchesCandidate(next, pending);
    const changedPosition = !state || next.deckId !== state.deckId || next.page !== state.page;
    const previous = state;
    state = next;
    if (previous && (previous.deckId !== next.deckId || previous.revision !== next.revision)) {
      if (presenter) invalidateDocument();
      else {
        forwardReceiver?.invalidate(previous, 'cancelled');
        resetInteraction(previous);
      }
    } else if (
      previous &&
      (!samePointerScope(previous, next) || previous.blackout !== next.blackout)
    )
      resetInteraction(previous);
    if (committed) {
      opened = true;
      alert = null;
    }
    if (opened || !presenter) frames.update(state);
    const audienceStatus = futureAudienceStatuses.get(next.sessionRevision);
    if (audienceStatus) acceptStatus(audienceStatus);
    for (const revision of futureAudienceStatuses.keys()) {
      if (revision <= next.sessionRevision) futureAudienceStatuses.delete(revision);
    }
    if (!presenter) el('blackout')!.hidden = !state.blackout;
    if (presenter) {
      if (committed) showHome(false);
      if (opened && (committed || changedPosition))
        void notes?.show(state.deckId, state.page, committed);
      syncPreview();
    }
    draw();
    updateTime();
    for (const waiter of deckWaiters) waiter();
  }

  async function applySwitch(next: DeckSwitch): Promise<void> {
    if (!acceptsSwitch(switchState, next)) return;
    const previous = switchState;
    if (next.kind === 'idle' && previous.kind === 'pending' && !matchesCandidate(state, previous)) {
      // The committed session and its terminal event travel on separate subscriptions.
      const snapshot = await invoke('snapshot');
      if (switchState !== previous) return;
      applySession(snapshot.session);
      if (snapshot.deckSwitch.requestId > next.requestId) {
        await applySwitch(snapshot.deckSwitch);
        return;
      }
    }
    if (!acceptsSwitch(switchState, next)) return;
    switchState = next;
    if (next.kind === 'pending') {
      cancelResync();
      if (!presenter) {
        forwardReceiver?.invalidate(state, 'cancelled');
        frames.discardResync();
      }
      resetInteraction();
    }
    frames.discardPreparation();
    if (
      presenter &&
      homeOpen &&
      opened &&
      next.kind === 'pending' &&
      next.deckId !== state.deckId
    ) {
      showHome(false);
    } else {
      draw();
    }
    for (const waiter of deckWaiters) waiter();
    if (
      next.kind !== 'pending' ||
      !next.requiredRoles.includes(role) ||
      matchesCandidate(state, next)
    )
      return;
    const outcome = await frames.prepare(next.candidate);
    if (switchState !== next || outcome === 'cancelled') return;
    await invoke('deck_switch_report', { requestId: next.requestId, outcome });
  }

  function waitForSwitch(id: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const check = () => {
        if (
          switchState.requestId >= id &&
          (switchState.requestId > id || switchState.kind !== 'pending')
        ) {
          deckWaiters.delete(check);
          resolve();
        }
      };
      deckWaiters.add(check);
      check();
    });
  }

  async function openDeck(deckId: string): Promise<void> {
    if (!presenter || !leave) return;
    let request: DeckSwitch | undefined;
    await leave.request('switch-deck', state.deckId, async () => {
      alert = null;
      request = await invoke('deck_switch_request', { deckId });
      void applySwitch(request).catch(fail);
    });
    if (request) await waitForSwitch(request.requestId);
  }

  async function action(kind: NativeActionKind, value?: string): Promise<void> {
    try {
      if (kind === 'selectDeck') {
        if (value) await openDeck(value);
        return;
      }
      if (switchState.kind === 'pending') return;
      if (kind === 'toggleBlackout' && presenter && slideshow.actual.visible !== true) return;
      const session = await invoke('transition', {
        input: { source: role, sequence: ++sequence, editing: false, action: { kind } },
      });
      alert = null;
      applySession(session);
      draw();
    } catch (cause) {
      fail(cause);
    }
  }

  function setSlideshow(next: SlideshowState): void {
    if (next.revision < slideshow.revision) return;
    const changed = next.revision !== slideshow.revision;
    const wasVisible = slideshow.actual.visible === true;
    slideshow = next;
    if (state && wasVisible && next.actual.visible !== true) {
      if (inputLog?.complete) inputLog.dirty = true;
      cancelResync();
      if (!presenter) {
        forwardReceiver?.invalidate(state, 'cancelled');
        frames.discardResync();
      }
      resetInteraction();
    }
    if (!presenter && initialized) frames.setAudienceVisible(next.actual.visible === true);
    if (!presenter) return;
    if (leave?.state)
      leave.state.slideshowContinues =
        leave.state.intent === 'library' && next.actual.visible === true;
    draw();
    if (changed) void refreshDisplays();
  }

  let displaysRequest = 0;
  async function refreshDisplays(): Promise<void> {
    const request = ++displaysRequest;
    try {
      const next = await invoke('displays');
      if (request !== displaysRequest) return;
      displays = next;
      draw();
    } catch (cause) {
      if (request === displaysRequest) fail(cause);
    }
  }

  async function slideshowCommand(command: 'apply' | 'swap' | 'end'): Promise<void> {
    const can = slideshowActions(
      slideshow,
      opened,
      switchState.kind === 'pending',
      displays.length,
    );
    if (command === 'apply' && can.startSlideshow) {
      const display = el<HTMLSelectElement>('displays')?.value;
      setSlideshow(
        await invoke('slideshow_apply', {
          displayIndex: display ? Number(display) : null,
          fullscreen: el<HTMLInputElement>('fullscreen')?.checked ?? false,
        }),
      );
    } else if (command === 'swap' && can.swapSlideshow) {
      setSlideshow(await invoke('slideshow_swap'));
    } else if (command === 'end' && can.endSlideshow) {
      setSlideshow(await invoke('slideshow_end'));
    }
  }

  function requestLeave(intent: 'library' | 'connect' | 'close', run: () => Promise<void>): void {
    if (state) void leave?.request(intent, state.deckId, run).catch(fail);
  }

  function returnToLibrary(): void {
    if (!homeOpen && switchState.kind !== 'pending')
      requestLeave('library', async () => showHome(true));
  }

  function exitFullscreen(): void {
    if (!presenter) void invoke('audience_exit_fullscreen').catch(fail);
  }

  function shortcutsBlocked(): boolean {
    const popover = el('slideshow-popover');
    return (
      !!settings?.open() ||
      !!leave?.state ||
      popover?.hidden === false ||
      !!document.querySelector('#stage-splitter[data-dragging],#stage-splitter:active')
    );
  }

  const eventSession: NativeSession[] = [];
  const eventSwitch: DeckSwitch[] = [];
  const subscriptions = [
    listen('slideshow-state', ({ payload }) => setSlideshow(payload)),
    listen('session', ({ payload }) => {
      if (initialized) applySession(payload);
      else eventSession.push(payload);
    }),
    listen('deck-switch', ({ payload }) => {
      if (initialized) void applySwitch(payload).catch(fail);
      else eventSwitch.push(payload);
    }),
  ];
  if (presenter) {
    subscriptions.push(
      listen('pointer-resync-result', ({ payload }) => receiveResync(payload)),
      listen('frame-status', ({ payload }) => acceptStatus(payload)),
      listen('presenter-window-state', ({ payload }) => {
        windowEventCount++;
        windowState = payload;
        draw();
      }),
      listen('presenter-close-requested', () => {
        if (initialized) requestLeave('close', () => invoke('app_exit'));
        else closeRequested = true;
      }),
    );
    mountPresenterView();
  } else {
    mountForwardCursor();
    subscriptions.push(
      listen('pointer-forward', ({ payload }) => {
        if (
          initialized &&
          ('cancelResync' in payload ||
            (slideshow.actual.visible === true &&
              switchState.kind !== 'pending' &&
              (!('kind' in payload) || frames.pointerSupported() || payload.kind === 'leave')))
        )
          forwardReceiver?.receive(payload, state);
      }),
      listen('frame-retry', ({ payload }) => {
        const status = frameStatuses.audience;
        if (
          status?.phase === 'failed' &&
          status.attemptId === payload.attemptId &&
          matchesAttempt(status) &&
          matchesAttempt(payload)
        )
          frames.retry();
      }),
      listen('frame-reload', ({ payload }) => {
        if (initialized && matchesDeck(payload)) frames.reload();
      }),
    );
  }
  const appearance = await mountAppearance();
  await Promise.all(subscriptions);
  const [initial] = await Promise.all([
    invoke('snapshot'),
    invoke('slideshow_get').then(setSlideshow).catch(fail),
  ]);
  if (presenter) {
    resyncOnResume = await invoke('settings_get')
      .then((preferences) => preferences.resyncOnResume === true)
      .catch(() => false);
  }
  const viewerOrigin = initial.viewerOrigin;
  const basePath = initial.viewerBasePath;
  registry = initial.decks;
  notesMode = initial.notesMode;
  const frame = el<HTMLIFrameElement>('deck')!;
  frames = new window.NativeFrameController(frame, {
    origin: viewerOrigin,
    basePath,
    decks: registry,
    onEscape: exitFullscreen,
    onInput: (kind) => {
      if (!homeOpen && !shortcutsBlocked()) void action(kind);
    },
    onPointer: (sample) => {
      if (!forwardSender) return;
      const forward = shouldCapture();
      if (shouldRecord() && inputLog?.record(sample, forward && !resync) === 'overflowed') {
        cancelResync();
        draw();
      }
      if (forward) forwardSender.sample(sample, state);
    },
    onRendered: (report, origin) => {
      if (inputLog && forwardDocument !== report.documentToken) {
        if (forwardDocument) invalidateDocument();
        inputLog.document(report.documentToken, resyncOnResume);
      }
      forwardDocument = report.documentToken;
      draw();
      rendered.set(report.url, report);
      void invoke('viewer_ready', { report: { ...report, origin } }).catch(console.error);
    },
    onDiagnostic: (diagnostic, origin) =>
      void invoke('viewer_ready', { report: { diagnostic, origin } }).catch(console.error),
    onError: (cause) => console.error('Slive frame', cause),
    onInvalidated: () => {
      invalidateDocument();
      draw();
    },
    onResyncOutcome: reportResync,
    onStatus: (status) => {
      if (presenter) acceptStatus(status);
      else {
        frameStatuses.audience = status;
        void invoke('viewer_status', { attempt: attemptOf(status), phase: status.phase }).catch(
          console.error,
        );
      }
    },
  });
  if (presenter) {
    notes = new NoteDrafts(
      {
        read: (deckId, page) => invoke('read_notes', { deckId, page }),
        save: (args) => invoke('save_notes', args),
        error: uiError,
        changed: draw,
      },
      notesMode,
      initial.notesAvailable,
    );
    leave = new LeaveGuard({
      pages: (deckId) => notes!.summaries(deckId).map(({ page }) => page),
      save: (deckId, pages) => notes!.savePages(deckId, pages),
      visible: () => slideshow.actual.visible === true,
      deckIds: () => notes!.deckIds(),
      changed: draw,
    });
    const nextFrame = el<HTMLIFrameElement>('next-preview');
    if (nextFrame)
      nextFrames = new window.NativeFrameController(nextFrame, {
        origin: viewerOrigin,
        basePath,
        decks: registry,
        onRendered: (report) => {
          if (
            preview.kind !== 'end' &&
            report.deckId === state.deckId &&
            report.sessionRevision === previewRevision &&
            preview.page === report.page &&
            preview.clickIndex === report.clickIndex
          ) {
            preview = { ...preview, status: 'ready' };
            draw();
          }
        },
        onError: (cause) => {
          console.error('Slive preview', cause);
          if (preview.kind !== 'end') preview = { ...preview, status: 'failed' };
          draw();
        },
      });
    settings = mountSettings({
      leave: (connect) => requestLeave('connect', connect),
      applyTheme: appearance.apply,
      setResync,
    });
    library = mountLibrary({
      origin: viewerOrigin,
      basePath,
      decks: registry,
      render: renderLibrary,
      titlesChanged: draw,
    });
  }

  // A ready acknowledgement may arrive on the same turn as the frame assignment.
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (!frames.message(event)) nextFrames?.message(event);
  });

  initialized = true;
  if (!presenter) frames.setAudienceVisible(slideshow.actual.visible === true);
  opened = initial.session.sessionRevision > 0;
  applySession(initial.session);
  void applySwitch(initial.deckSwitch).catch(fail);
  for (const next of eventSwitch) void applySwitch(next).catch(fail);
  for (const next of eventSession) applySession(next);
  if (closeRequested) requestLeave('close', () => invoke('app_exit'));

  window.__nativePoc = {
    action,
    invoke,
    getState: () => state,
    getDrafts: () => notes?.snapshot() ?? {},
    rendered,
    getOrigin: () => viewerOrigin,
    getFrameDocumentToken: (id) => (id === 'deck' ? frames : nextFrames)?.documentToken() ?? null,
    toggleForwarding,
    forwarding: shouldCapture,
    resyncEnabled: () => resyncOnResume,
    setResync,
    frames,
  };

  window.addEventListener(
    'keydown',
    (event) => {
      if (!presenter && event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) exitFullscreen();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (shortcutsBlocked() || target?.closest('#stage-splitter')) return;
      if (
        !homeOpen &&
        presenter &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.key === 'ArrowLeft' &&
        !event.repeat
      ) {
        event.preventDefault();
        returnToLibrary();
        return;
      }
      if (event.key === 'Escape' && target?.closest('#notes')) {
        event.preventDefault();
        notes?.endEdit();
        el<HTMLElement>('notes-read')?.focus();
        return;
      }
      if (
        homeOpen ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        target?.closest('input,textarea,select,[contenteditable=true],[contenteditable=""]') ||
        (target?.closest('button,summary,a') && ['Enter', ' '].includes(event.key))
      )
        return;
      const kind = ['ArrowRight', 'ArrowDown', ' ', 'Enter', 'PageDown'].includes(event.key)
        ? 'next'
        : ['ArrowLeft', 'ArrowUp', 'Backspace', 'PageUp'].includes(event.key)
          ? 'previous'
          : ['b', 'B', '.'].includes(event.key)
            ? 'toggleBlackout'
            : null;
      if (kind) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void action(kind);
      }
    },
    true,
  );

  if (!presenter) return;
  window.addEventListener('blur', () => {
    // Focusing the deck iframe can also blur the top-level window.
    setTimeout(() => {
      if (!document.hasFocus() && shouldCapture()) {
        resetInteraction();
        draw();
      }
    }, 0);
  });
  document.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerType === 'mouse') {
        if (interruptLog(!resync && shouldCapture())) draw();
        forwardSender?.cancelDrag();
      }
    },
    true,
  );
  document.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType === 'mouse' && event.buttons === 0) {
        if (interruptLog(!resync && shouldCapture())) draw();
        forwardSender?.cancelDrag();
      }
    },
    true,
  );
  const handlers: Record<string, (button: HTMLButtonElement) => void | Promise<unknown>> = {
    previous: () => action('previous'),
    next: () => action('next'),
    toggleForwarding,
    retryFrame,
    retryResync: () => {
      if (resyncIssue === 'failed') {
        startResync();
        draw();
      }
    },
    reopenDeck,
    toggleBlackout: () => action('toggleBlackout'),
    toggleTimer: () => action('toggleTimer'),
    resetTimer: () => action('resetTimer'),
    home: returnToLibrary,
    'slideshow-apply': () => slideshowCommand('apply'),
    'slideshow-swap': () => slideshowCommand('swap'),
    'slideshow-end': () => slideshowCommand('end'),
    'note-edit': () => notes!.edit(),
    'note-save': () => notes!.savePages(state.deckId, [state.page]),
    'note-retry': () => notes!.show(state.deckId, state.page, true),
    'draft-save': () =>
      notes!.savePages(
        state.deckId,
        notes!.summaries(state.deckId, state.page).map(({ page }) => page),
      ),
    'leave-confirm': () => leave!.confirm(),
    'leave-cancel': () => leave!.cancel(),
    'leave-skip': () => leave!.skip(),
    'switch-retry': () =>
      switchState.kind === 'failed' ? openDeck(switchState.deckId) : undefined,
    'alert-dismiss': () => {
      alert = null;
      if (switchState.kind === 'failed') dismissedSwitch = switchState.requestId;
      draw();
    },
    'library-retry': () => library?.retry(),
    'window-minimize': () => invoke('presenter_window_minimize'),
    'window-toggle-maximize': () => invoke('presenter_window_toggle_maximize'),
    'window-close': () => requestLeave('close', () => invoke('app_exit')),
  };
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLButtonElement>('button');
    if (!button || button.disabled) return;
    const run =
      button.dataset.action && Object.hasOwn(handlers, button.dataset.action)
        ? handlers[button.dataset.action]
        : null;
    if (run)
      void Promise.resolve()
        .then(() => run(button))
        .catch(fail);
    else if (button.matches('.deck-card[data-deck-id]') && button.dataset.deckId)
      void openDeck(button.dataset.deckId).catch(fail);
    else if (button.closest('#library-categories')) library?.selectCategory(button);
    else if (button.id === 'slideshow-chip') void refreshDisplays();
  });
  el<HTMLTextAreaElement>('notes')?.addEventListener('input', (event) =>
    notes!.input((event.target as HTMLTextAreaElement).value),
  );
  document.addEventListener('mousedown', (event) => {
    const edge = resizeEdge(event, windowState);
    if (edge) void invoke('presenter_window_start_resize', { edge }).catch(fail);
  });

  const windowVersion = windowEventCount;
  void invoke('presenter_window_get')
    .then((value) => {
      if (windowVersion !== windowEventCount) return;
      windowState = value;
      draw();
    })
    .catch(fail);
  void refreshDisplays();
  window.setInterval(updateTime, 200);
}

void mountApp();

import { resyncCapable } from '@slidock/protocol';
import { sameResyncRequest } from './input-forward';
import {
  encodeDeckPath,
  isCanonicalBasePath,
  isNativeBridgeDiagnostic,
  isNativeBridgeFailure,
  isNativeNavigationAction,
  isNativePointerSample,
  isNativeRenderedReport,
  parseNativeBridgeReady,
} from '@slidock/protocol/contracts';

type BridgeReady = NonNullable<ReturnType<typeof parseNativeBridgeReady>>;

interface FrameAttempt {
  id: number;
  deadline: number;
  phase: NativeFrameStatus['phase'];
}

// At most two documents per viewport. Only Rust state may change their routes.
interface NativeFrameSlot {
  frame: HTMLIFrameElement;
  deckId: string | null;
  generation: number;
  awaitingLoad: boolean;
  readyCandidate: BridgeReady | null;
  expiredTokens: Set<string>;
  renderConfirmed: boolean;
  pointerProtocol: number;
  trustedInput: boolean;
  token: string | null;
  mount: string | null;
  loadState: NativeSession | null;
  desired: NativeSession | null;
  attempt: FrameAttempt | null;
  timer: number | null;
  sendingRevision: number | null;
  sentAt: number | null;
}

type Rendered = { report: NativeRenderedReport; origin: string };
type PendingReplay = Map<number, NativePointerReplay[]>;

interface Resync {
  request: NativeResyncRequest;
  slot: NativeFrameSlot;
  pending: PendingReplay;
  heldLive: NativePointerReplay[];
  rendered: Rendered | null;
  promoted: boolean;
  acknowledged: boolean;
  waiting: {
    id: number;
    page: number;
    size: number;
    documentToken: string;
    generation: number;
    timer: number;
  } | null;
}

const previewViewport = { width: 960, height: 540 };
const renderBudgetMs = 15_000;
const renderTimeout = 'スライドの描画確認がタイムアウトしました';

// The controlled frame protocol is typed here; retain the existing runtime
// origin, mount, token and revision checks below.
interface NativeFrameMessage {
  nativeBridgeReady?: unknown;
  nativeFailure?: NativeBridgeFailure;
  nativeDiagnostic?: NativeBridgeDiagnostic;
  nativeEscape?: boolean;
  nativePointer?: NativePointerSample;
  nativePointerReplayed?: number;
  nativeInput?: NativeNavigationAction;
  documentToken?: string;
  nativeRendered?: NativeRenderedReport;
}

function isNativeFrameMessage(value: unknown): value is NativeFrameMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  return (
    (!Object.hasOwn(data, 'nativeFailure') || isNativeBridgeFailure(data.nativeFailure)) &&
    (!Object.hasOwn(data, 'nativeDiagnostic') || isNativeBridgeDiagnostic(data.nativeDiagnostic)) &&
    (!Object.hasOwn(data, 'nativeEscape') || data.nativeEscape === true) &&
    (!Object.hasOwn(data, 'nativePointer') || isNativePointerSample(data.nativePointer)) &&
    (!Object.hasOwn(data, 'nativePointerReplayed') ||
      (typeof data.nativePointerReplayed === 'number' &&
        Number.isSafeInteger(data.nativePointerReplayed) &&
        data.nativePointerReplayed > 0)) &&
    (!Object.hasOwn(data, 'nativeInput') || isNativeNavigationAction(data.nativeInput)) &&
    (!Object.hasOwn(data, 'documentToken') || typeof data.documentToken === 'string') &&
    (!Object.hasOwn(data, 'nativeRendered') || isNativeRenderedReport(data.nativeRendered))
  );
}

window.NativeFrameController = class implements NativeFrameControllerInstance {
  declare origin: string;
  declare decks: NativeDeck[];
  private readonly basePath: string;
  declare callbacks: Required<NativeFrameCallbacks>;
  declare preview: boolean;
  declare active: NativeFrameSlot;
  declare standby: NativeFrameSlot | null;
  declare latest: NativeSession | null;
  private readonly role: NativeFrameRole;
  private audienceVisible = false;
  private attemptId = 0;
  private mountId = 0;
  private capturePointer = false;
  private resyncing: Resync | null = null;
  private replayId = 0;
  private preparation: {
    slot: NativeFrameSlot;
    state: NativeSession;
    settled: boolean;
    rendered: Rendered | null;
    finish: (outcome: 'ready' | 'failed' | 'cancelled') => void;
  } | null = null;
  declare readonly stats: NativeFrameStats;

  constructor(
    frame: HTMLIFrameElement,
    {
      origin,
      basePath,
      decks,
      onRendered = () => {},
      onInput = () => {},
      onPointer = () => {},
      onEscape = () => {},
      onDiagnostic = () => {},
      onError = () => {},
      onInvalidated = () => {},
      onStatus = () => {},
      onResyncOutcome = () => {},
    }: { origin: string; basePath: string; decks: NativeDeck[] } & NativeFrameCallbacks,
  ) {
    this.origin = origin;
    this.basePath = basePath;
    this.decks = decks;
    this.callbacks = {
      onRendered,
      onInput,
      onPointer,
      onEscape,
      onDiagnostic,
      onError,
      onInvalidated,
      onStatus,
      onResyncOutcome,
    };
    this.preview = frame.id === 'next-preview';
    this.role = document.body.classList.contains('audience') ? 'audience' : 'presenter';
    this.active = this.slot(frame);
    this.standby = null;
    this.latest = null;
    this.updateAudienceFrame(this.active);
    this.stats = {
      documentLoads: 0,
      swaps: 0,
      acknowledgements: 0,
      documentTokens: [],
      readyLatenciesMs: [],
    };
    if (this.preview) {
      // Slidev's CSS zoom leaves WebKit's text too large in a small viewport.
      // Lay out the slide at playback size and scale the whole iframe instead.
      const container = frame.parentElement!;
      const resize = () => {
        const scale = Math.min(
          container.clientWidth / previewViewport.width,
          container.clientHeight / previewViewport.height,
        );
        const transform = `scale(${scale})`;
        this.active.frame.style.transform = transform;
        if (this.standby) this.standby.frame.style.transform = transform;
      };
      frame.style.width = `${previewViewport.width}px`;
      frame.style.height = `${previewViewport.height}px`;
      frame.style.transformOrigin = 'top left';
      resize();
      new ResizeObserver(resize).observe(container);
    }
  }

  slot(frame: HTMLIFrameElement): NativeFrameSlot {
    const slot: NativeFrameSlot = {
      frame,
      deckId: null,
      generation: 0,
      awaitingLoad: false,
      readyCandidate: null,
      expiredTokens: new Set(),
      renderConfirmed: false,
      pointerProtocol: 0,
      trustedInput: false,
      token: null,
      mount: null,
      loadState: null,
      desired: null,
      attempt: null,
      timer: null,
      sendingRevision: null,
      sentAt: null,
    };
    frame.addEventListener('load', () => this.loaded(slot));
    return slot;
  }

  private loaded(slot: NativeFrameSlot): void {
    if (
      !slot.desired ||
      !slot.deckId ||
      slot.attempt?.phase === 'failed' ||
      !slot.frame.src ||
      this.blank(slot.frame)
    )
      return;
    if (this.expireAttempt(slot)) return;
    if (slot.awaitingLoad) {
      slot.awaitingLoad = false;
      const ready = slot.readyCandidate;
      slot.readyCandidate = null;
      if (ready) this.adoptReady(slot, ready);
      return;
    }
    this.invalidateDocument(slot);
  }

  private blank(frame: HTMLIFrameElement): boolean {
    const blankUrl = /^about:blank(?:[?#]|$)/;
    if (blankUrl.test(frame.src)) return true;
    try {
      return blankUrl.test(frame.contentWindow?.location.href ?? '');
    } catch {
      // Cross-origin viewers expose the WindowProxy but hide its document URL.
      return false;
    }
  }

  private invalidateDocument(slot: NativeFrameSlot): void {
    if (this.resyncing?.slot === slot && !this.resyncing.promoted && slot.token !== null) {
      this.endResync('failed');
      return;
    }
    const wasConfirmed = slot.renderConfirmed;
    this.resetDocument(slot);
    if (this.preparation?.slot === slot) this.preparation.rendered = null;
    if (slot === this.active) this.endResync('failed');
    if (wasConfirmed || slot.attempt?.phase !== 'loading') this.beginAttempt(slot);
    else this.armTimeout(slot, slot.attempt);
    if (slot === this.active && !this.preview) this.callbacks.onInvalidated(this.role);
  }

  private resetDocument(slot: NativeFrameSlot): void {
    this.clearTimer(slot);
    slot.generation++;
    if (slot.token !== null) slot.expiredTokens.add(slot.token);
    if (slot.readyCandidate) slot.expiredTokens.add(slot.readyCandidate.documentToken);
    slot.awaitingLoad = false;
    slot.readyCandidate = null;
    slot.token = null;
    slot.pointerProtocol = 0;
    slot.trustedInput = false;
    slot.renderConfirmed = false;
    slot.sendingRevision = null;
    slot.sentAt = null;
    this.updateAudienceFrame(slot);
  }

  private updateAudienceFrame(slot: NativeFrameSlot): void {
    if (this.preview || this.role !== 'audience') return;
    if (slot.renderConfirmed) slot.frame.classList.remove('native-frame-unconfirmed');
    else slot.frame.classList.add('native-frame-unconfirmed');
    if (slot === this.active) {
      const phase = slot.renderConfirmed
        ? 'ready'
        : slot.attempt?.phase === 'failed'
          ? 'failed'
          : 'loading';
      slot.frame.parentElement?.setAttribute('data-frame-state', phase);
    }
  }

  private spare(): NativeFrameSlot {
    if (!this.standby) {
      const frame = this.active.frame.cloneNode(false) as HTMLIFrameElement;
      frame.removeAttribute('src');
      frame.removeAttribute('id');
      frame.removeAttribute('hidden');
      frame.classList.add('native-standby');
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      this.active.frame.after(frame);
      this.standby = this.slot(frame);
    }
    return this.standby;
  }

  prepare(state: NativeSession): Promise<'ready' | 'failed' | 'cancelled'> {
    this.discardResync();
    this.discardPreparation();
    if (!this.routeFor(state)) return Promise.resolve('failed');
    if (
      this.active.deckId === state.deckId &&
      this.active.desired?.revision === state.revision &&
      this.active.renderConfirmed
    )
      return Promise.resolve('ready');
    const slot = this.spare();
    return new Promise((finish) => {
      this.preparation = { slot, state, finish, settled: false, rendered: null };
      this.navigate(slot, state);
    });
  }

  discardPreparation(): void {
    const prepared = this.preparation;
    if (!prepared) return;
    this.preparation = null;
    this.clearSlot(prepared.slot);
    prepared.finish('cancelled');
  }

  private clearSlot(slot: NativeFrameSlot): void {
    this.cancel(slot);
    slot.deckId = null;
    slot.frame.removeAttribute('src');
  }

  resyncSupported(): boolean | undefined {
    if (
      !this.active.token ||
      this.active.deckId !== this.latest?.deckId ||
      this.active.desired?.revision !== this.latest?.revision
    )
      return undefined;
    return resyncCapable(this.active.pointerProtocol) && this.active.trustedInput;
  }

  retry(): void {
    if (!this.latest) return;
    const target = this.sessionSlot(this.latest);
    if (target?.attempt?.phase === 'failed') this.reload();
  }

  setAudienceVisible(visible: boolean): void {
    if (this.preview || this.role !== 'audience' || visible === this.audienceVisible) return;
    this.audienceVisible = visible;
    if (visible) {
      if (this.latest) this.update(this.latest);
      return;
    }
    this.discardResync();
    this.discardPreparation();
    // Unmapped WebKit views can stop rAF while both render deadlines keep
    // advancing. Start unfinished work afresh only after the window is shown.
    for (const slot of [this.active, this.standby]) {
      if (slot?.attempt?.phase === 'loading') this.clearSlot(slot);
    }
  }

  reload(): void {
    if (!this.latest) return;
    this.discardResync();
    this.discardPreparation();
    const target = this.sessionSlot(this.latest) ?? this.active;
    if (this.role === 'audience' && !this.audienceVisible) {
      this.clearSlot(target);
      return;
    }
    this.navigate(target, this.latest);
  }

  resync(request: NativeResyncRequest, samples: NativePointerSample[]): void {
    const latest = this.latest;
    if (!latest || latest.deckId !== request.deckId || latest.revision !== request.revision) {
      this.callbacks.onResyncOutcome({ ...request, result: 'cancelled' });
      return;
    }
    this.discardResync();
    const supported = this.resyncSupported();
    if (!supported || this.preparation) {
      this.callbacks.onResyncOutcome({
        ...request,
        result: supported === false ? 'unsupported' : 'failed',
      });
      return;
    }
    const pending: PendingReplay = new Map();
    for (const sample of samples) this.queueReplay(pending, sample);
    const slot = this.spare();
    this.resyncing = {
      request,
      slot,
      pending,
      heldLive: [],
      rendered: null,
      promoted: false,
      acknowledged: false,
      waiting: null,
    };
    this.navigate(slot, latest);
  }

  discardResync(request?: NativeResyncRequest): void {
    if (!request || (this.resyncing && sameResyncRequest(this.resyncing.request, request)))
      this.endResync('cancelled');
  }

  private endResync(result: Exclude<NativePointerResyncOutcome['result'], 'promoted'>): void {
    const syncing = this.resyncing;
    if (!syncing) return;
    this.resyncing = null;
    if (syncing.waiting) {
      const { timer, id, documentToken } = syncing.waiting;
      window.clearTimeout(timer);
      if (syncing.slot.token === documentToken)
        this.postPointer(syncing.slot, { nativePointerReplayCancel: id });
    }
    if (!syncing.promoted) {
      this.clearSlot(syncing.slot);
      if ((result === 'failed' || result === 'unsupported') && this.pointerSupported()) {
        for (const event of syncing.heldLive) {
          if (event.page === this.latest?.page && event.clickIndex === this.latest.clickIndex)
            this.postPointer(this.active, { nativePointerReplay: event });
        }
      }
    }
    this.callbacks.onResyncOutcome({ ...syncing.request, result });
  }

  private queueReplay(pending: PendingReplay, event: NativePointerReplay): void {
    const samples = pending.get(event.page);
    if (samples) samples.push(event);
    else pending.set(event.page, [event]);
  }

  private replayPending(syncing: Resync): void {
    const { rendered, slot } = syncing;
    if (
      this.resyncing !== syncing ||
      syncing.waiting ||
      !rendered ||
      slot.token === null ||
      rendered.report.sessionRevision !== this.latest?.sessionRevision
    )
      return;

    const page = rendered.report.page;
    // A route change already resets the old page's pointer scope in the bridge.
    // A queued interaction reset alone does not require revisiting that page.
    for (const [pendingPage, samples] of syncing.pending) {
      if (pendingPage !== page && samples.every(({ kind }) => kind === 'reset'))
        syncing.pending.delete(pendingPage);
    }
    const samples = syncing.pending.get(page);
    if (samples || !syncing.acknowledged) {
      const id = ++this.replayId;
      const generation = slot.generation;
      const documentToken = slot.token;
      syncing.waiting = {
        id,
        page,
        size: samples?.length ?? 0,
        documentToken,
        generation,
        timer: window.setTimeout(() => {
          if (
            this.resyncing === syncing &&
            slot.generation === generation &&
            syncing.waiting?.id === id
          )
            this.endResync('failed');
        }, 5000),
      };
      this.postPointer(slot, { nativePointerReplayLog: { id, samples: samples ?? [] } });
      return;
    }
    if (!syncing.promoted) {
      syncing.promoted = true;
      syncing.heldLive = [];
      this.promote(slot);
      this.emitStatus(slot);
      this.callbacks.onResyncOutcome({ ...syncing.request, result: 'promoted' });
      this.callbacks.onRendered(rendered.report, rendered.origin);
    }
    if (syncing.pending.size === 0) this.endResync('completed');
  }

  private replayed(syncing: Resync, id: number, documentToken: string | undefined): void {
    const waiting = syncing.waiting;
    if (
      this.resyncing !== syncing ||
      waiting?.id !== id ||
      waiting.documentToken !== documentToken ||
      waiting.documentToken !== syncing.slot.token ||
      waiting.generation !== syncing.slot.generation
    )
      return;
    window.clearTimeout(waiting.timer);
    syncing.waiting = null;
    syncing.acknowledged = true;
    const samples = syncing.pending.get(waiting.page);
    if (samples) {
      samples.splice(0, waiting.size);
      if (!samples.length) syncing.pending.delete(waiting.page);
    }
    // Deferred batches can finish during a navigation. Their ACK still commits
    // the original page, while the next batch waits for the new rendered state.
    if (syncing.promoted && syncing.pending.size === 0) this.endResync('completed');
    else this.replayPending(syncing);
  }

  update(state: NativeSession): void {
    if (this.latest && state.sessionRevision < this.latest.sessionRevision) return;
    if (!this.routeFor(state)) {
      this.callbacks.onError('スライドのページまたはクリック位置が無効です');
      return;
    }
    if (this.latest?.deckId !== state.deckId || this.latest.revision !== state.revision)
      this.discardResync();
    this.latest = { ...state };
    if (this.role === 'audience' && !this.audienceVisible) return;
    const prepared = this.preparation;
    if (
      prepared?.rendered &&
      prepared.state.sessionRevision === state.sessionRevision &&
      prepared.state.deckId === state.deckId &&
      prepared.state.revision === state.revision &&
      prepared.state.page === state.page &&
      prepared.state.clickIndex === state.clickIndex
    ) {
      this.preparation = null;
      this.promote(prepared.slot);
      this.emitStatus(prepared.slot);
      this.callbacks.onRendered(prepared.rendered.report, prepared.rendered.origin);
      return;
    }
    if (!prepared || prepared.state.sessionRevision <= state.sessionRevision)
      this.discardPreparation();
    const target = this.sessionSlot(state);
    if (target === this.active) {
      if (this.resyncing && !this.resyncing.promoted) {
        this.resyncing.slot.desired = this.latest;
        this.send(this.resyncing.slot);
      } else if (this.standby?.desired && !this.preparation) this.cancel(this.standby);
    }
    if (target) {
      const scopeChanged = target.desired?.sessionRevision !== state.sessionRevision;
      target.desired = this.latest;
      if (scopeChanged && !target.renderConfirmed) this.emitStatus(target);
      this.send(target);
      return;
    }
    this.discardResync();
    if (this.active.deckId) this.discardPreparation();
    this.navigate(this.active.deckId ? this.spare() : this.active, this.latest);
  }

  private sessionSlot(state: NativeSession): NativeFrameSlot | undefined {
    return [this.active, this.standby].find(
      (slot): slot is NativeFrameSlot =>
        !!slot &&
        slot !== this.preparation?.slot &&
        (slot !== this.resyncing?.slot || this.resyncing.promoted) &&
        slot.deckId === state.deckId &&
        slot.desired?.revision === state.revision,
    );
  }

  private routeFor(state: NativeSession): { deck: NativeDeck; pathname: string } | undefined {
    const deck = this.decks.find(({ id }) => id === state.deckId);
    if (
      !deck ||
      !Number.isSafeInteger(state.page) ||
      state.page < 1 ||
      state.page > deck.clickTotals.length ||
      !Number.isSafeInteger(state.clickIndex) ||
      state.clickIndex < 0 ||
      state.clickIndex > 0xffff_ffff ||
      state.clickIndex > deck.clickTotals[state.page - 1] ||
      !deck.id
        .split('/')
        .every(
          (segment) => /^[A-Za-z0-9._~-]+$/.test(segment) && segment !== '.' && segment !== '..',
        )
    )
      return;
    const id = encodeDeckPath(deck.id);
    if (deck.routing.kind === 'directory-index') {
      if (!isCanonicalBasePath(this.basePath) || deck.entry !== `${this.basePath}${id}/1/`) return;
      return { deck, pathname: `${this.basePath}${id}/${state.page}/` };
    }
    if (this.basePath === '/' && (deck.entry === `/${id}/1` || deck.entry === `/${id}/index.html`))
      return { deck, pathname: `/${id}/${state.page}` };
  }

  private navigate(target: NativeFrameSlot, state: NativeSession): void {
    const route = this.routeFor(state);
    if (!route) return;
    const invalidateActive = target === this.active && target.desired !== null;
    this.cancel(target);
    target.deckId = state.deckId;
    target.awaitingLoad = true;
    target.mount = `${Date.now()}-${++this.mountId}-${Math.random().toString(36).slice(2)}`;
    target.desired = state;
    target.loadState = state;
    const query = new URLSearchParams({
      clicks: String(state.clickIndex),
      embedded: 'true',
      nativeMount: target.mount,
      nativeProtocol: '1',
      nativeParentOrigin: location.origin,
    });
    if (route.deck.playback?.kind === 'revision-query') query.set('revision', state.revision);
    if (this.preview) query.set('nativePreview', 'true');
    target.frame.src = `${this.origin}${route.pathname}?${query}`;
    this.beginAttempt(target);
    if (invalidateActive && !this.preview) this.callbacks.onInvalidated(this.role);
  }

  cancel(slot: NativeFrameSlot): void {
    slot.attempt = null;
    this.resetDocument(slot);
    slot.desired = null;
    slot.mount = null;
    slot.loadState = null;
  }

  private clearTimer(slot: NativeFrameSlot): void {
    if (slot.timer !== null) window.clearTimeout(slot.timer);
    slot.timer = null;
  }

  private beginAttempt(slot: NativeFrameSlot): void {
    slot.attempt = {
      id: ++this.attemptId,
      deadline: performance.now() + renderBudgetMs,
      phase: 'loading',
    };
    this.armTimeout(slot, slot.attempt);
    if (!slot.renderConfirmed) this.emitStatus(slot);
  }

  private armTimeout(slot: NativeFrameSlot, attempt: FrameAttempt): void {
    const generation = slot.generation;
    const syncing = this.resyncing?.slot === slot ? this.resyncing : null;
    const timer = window.setTimeout(
      () => {
        if (
          slot.generation === generation &&
          slot.attempt === attempt &&
          slot.timer === timer &&
          (this.resyncing?.slot === slot ? this.resyncing : null) === syncing
        )
          this.fail(slot, renderTimeout);
      },
      Math.max(0, attempt.deadline - performance.now()),
    );
    slot.timer = timer;
  }

  private expireAttempt(slot: NativeFrameSlot): boolean {
    const attempt = slot.attempt;
    if (attempt?.phase !== 'loading' || performance.now() < attempt.deadline) return false;
    this.fail(slot, renderTimeout);
    return true;
  }

  private emitStatus(slot: NativeFrameSlot): void {
    const { attempt, desired } = slot;
    if (this.preview || !attempt || !desired || this.sessionSlot(desired) !== slot) return;
    this.callbacks.onStatus({
      role: this.role,
      deckId: desired.deckId,
      revision: desired.revision,
      sessionRevision: desired.sessionRevision,
      attemptId: attempt.id,
      phase: attempt.phase,
    });
  }

  private fail(slot: NativeFrameSlot, message: string): void {
    const attempt = slot.attempt;
    if (!attempt || attempt.phase === 'failed') return;
    const wasConfirmed = slot.renderConfirmed;
    attempt.phase = 'failed';
    if (this.resyncing?.slot === slot && !this.resyncing.promoted) {
      this.endResync('failed');
      return;
    }
    if (slot === this.active) this.endResync('failed');
    this.resetDocument(slot);
    if (this.preparation?.slot === slot) {
      this.preparation.rendered = null;
      if (!this.preparation.settled) {
        this.preparation.settled = true;
        this.preparation.finish('failed');
      }
      return;
    }
    if (slot === this.active && wasConfirmed && !this.preview)
      this.callbacks.onInvalidated(this.role);
    this.emitStatus(slot);
    this.callbacks.onError(message);
  }

  private send(slot: NativeFrameSlot): void {
    if (
      slot.token === null ||
      !slot.desired ||
      slot.attempt?.phase === 'failed' ||
      this.expireAttempt(slot)
    )
      return;
    if (slot.sendingRevision !== slot.desired.sessionRevision) {
      if (slot.attempt?.phase !== 'loading') this.beginAttempt(slot);
      slot.sendingRevision = slot.desired.sessionRevision;
      slot.sentAt = performance.now();
    }
    slot.frame.contentWindow?.postMessage(
      { nativeState: slot.desired },
      this.origin.startsWith('http') ? this.origin : '*',
    );
  }

  private adoptReady(slot: NativeFrameSlot, ready: BridgeReady): void {
    if (
      this.resyncing?.slot === slot &&
      !(resyncCapable(ready.pointerProtocol) && ready.trustedInput === true)
    ) {
      this.endResync('unsupported');
      return;
    }
    slot.token = ready.documentToken;
    slot.loadState = null;
    slot.pointerProtocol = ready.pointerProtocol ?? 0;
    slot.trustedInput = ready.trustedInput === true;
    this.stats.documentLoads++;
    this.stats.documentTokens.push(slot.token);
    this.send(slot);
  }

  private bridgeReady(slot: NativeFrameSlot, ready: BridgeReady): void {
    if (
      ready.deckId !== slot.deckId ||
      ready.mount !== slot.mount ||
      slot.expiredTokens.has(ready.documentToken) ||
      ready.documentToken === slot.token ||
      ready.documentToken === slot.readyCandidate?.documentToken
    )
      return;
    // Rust can advance while the document loads. Ready describes the URL we loaded.
    const state = slot.loadState ?? slot.desired;
    const route = state && this.routeFor(state);
    if (
      state &&
      route?.deck.routing.kind === 'directory-index' &&
      (!slot.mount ||
        !this.matchesStaticUrl(ready.url, route.pathname, state.clickIndex, slot.mount))
    )
      return;
    if (slot.token !== null || slot.readyCandidate) {
      // The WindowProxy can deliver a new document's ready before its load.
      this.invalidateDocument(slot);
      if (!slot.desired) return;
      slot.awaitingLoad = true;
    }
    if (ready.protocolVersion !== 1) {
      this.fail(slot, 'Web側のNative連携プロトコルが対応していません');
      return;
    }
    if (slot.awaitingLoad) slot.readyCandidate = ready;
    else this.adoptReady(slot, ready);
  }

  private matchesStaticUrl(
    value: unknown,
    pathname: string,
    clickIndex: number,
    mount: string | null,
  ): boolean {
    if (
      typeof value !== 'string' ||
      value.split(/[?#]/, 1)[0] !== `${this.origin}${pathname}` ||
      !URL.canParse(value)
    )
      return false;
    const query = new URL(value).searchParams;
    const clicks = query.getAll('clicks');
    return (
      clicks.length === 1 &&
      /^[0-9]+$/.test(clicks[0]) &&
      Number(clicks[0]) === clickIndex &&
      this.queryMatches(query, 'embedded', 'true') &&
      this.queryMatches(query, 'nativePreview', this.preview ? 'true' : null) &&
      this.queryMatches(query, 'nativeMount', mount) &&
      this.queryMatches(query, 'nativeProtocol', mount === null ? null : '1') &&
      this.queryMatches(query, 'nativeParentOrigin', mount === null ? null : location.origin)
    );
  }

  private queryMatches(query: URLSearchParams, key: string, expected: string | null): boolean {
    const values = query.getAll(key);
    return expected === null ? values.length === 0 : values.length === 1 && values[0] === expected;
  }

  message(event: MessageEvent<unknown>): boolean {
    const slot = [this.active, this.standby].find(
      (candidate) => candidate && event.source === candidate.frame.contentWindow,
    );
    // WebKit custom schemes can report null; the exact controlled WindowProxy
    // and its per-navigation mount token still gate every accepted report.
    if (
      !slot ||
      !(
        event.origin === this.origin ||
        (!this.origin.startsWith('http') && event.origin === 'null')
      )
    )
      return false;
    if (!isNativeFrameMessage(event.data)) return true;
    const data = event.data;
    const ready = parseNativeBridgeReady(data.nativeBridgeReady);
    if (Object.hasOwn(data, 'nativeBridgeReady') && !ready) return true;
    if (data.nativeDiagnostic) this.callbacks.onDiagnostic(data.nativeDiagnostic, event.origin);
    if (!slot.desired || slot.attempt?.phase === 'failed' || this.expireAttempt(slot)) return true;
    if (ready) {
      this.bridgeReady(slot, ready);
      return true;
    }
    const prepared = this.preparation?.slot === slot ? this.preparation : null;
    const syncing = this.resyncing?.slot === slot ? this.resyncing : null;
    const expected = prepared?.state ?? this.latest;
    const token = slot.token ?? slot.readyCandidate?.documentToken;
    if (
      data.nativeFailure &&
      slot.desired.sessionRevision === expected?.sessionRevision &&
      !slot.expiredTokens.has(data.nativeFailure.documentToken) &&
      (token !== undefined
        ? data.nativeFailure.documentToken === token
        : slot.mount !== null && data.nativeFailure.mount === slot.mount)
    ) {
      this.fail(slot, data.nativeFailure.message);
      return true;
    }
    if (
      (data.nativeInput || data.nativeEscape) &&
      data.documentToken === slot.token &&
      slot === this.active &&
      this.activeDocumentReady()
    ) {
      if (data.nativeEscape) this.callbacks.onEscape();
      else if (data.nativeInput) this.callbacks.onInput(data.nativeInput);
    }
    if (
      data.nativePointer &&
      data.documentToken === slot.token &&
      slot === this.active &&
      this.pointerSupported()
    )
      this.callbacks.onPointer(data.nativePointer);
    if (data.nativePointerReplayed && syncing) {
      this.replayed(syncing, data.nativePointerReplayed, data.documentToken);
      return true;
    }
    if (data.nativeRendered) {
      const report = data.nativeRendered;
      const desired = slot.desired;
      const route = this.routeFor(desired);
      if (
        slot.token === null ||
        slot.sentAt === null ||
        report.documentToken !== slot.token ||
        !report.loaded ||
        report.deckId !== desired.deckId ||
        report.page !== desired.page ||
        report.clickIndex !== desired.clickIndex ||
        report.sessionRevision !== desired.sessionRevision ||
        report.sessionRevision !== expected?.sessionRevision ||
        !route
      )
        return true;
      if (route.deck.routing.kind === 'directory-index') {
        if (!this.matchesStaticUrl(report.url, route.pathname, desired.clickIndex, null))
          return true;
      } else if (route.deck.playback?.kind === 'revision-query') {
        let reportedRevision: string | null = null;
        try {
          const reportedUrl = new URL(report.url);
          if (this.origin.startsWith('http') && reportedUrl.origin !== this.origin) return true;
          const revisions = reportedUrl.searchParams.getAll('revision');
          if (revisions.length === 1) reportedRevision = revisions[0];
        } catch {
          return true;
        }
        if (reportedRevision !== desired.revision) return true;
      }
      const newlyConfirmed = !slot.renderConfirmed;
      const wasLoading = slot.attempt?.phase === 'loading';
      this.clearTimer(slot);
      if (slot.attempt) slot.attempt.phase = 'ready';
      slot.renderConfirmed = true;
      this.updateAudienceFrame(slot);
      this.stats.acknowledgements++;
      report.nativeReadyLatencyMs = performance.now() - slot.sentAt;
      this.stats.readyLatenciesMs.push(report.nativeReadyLatencyMs);
      if (this.stats.readyLatenciesMs.length > 100) this.stats.readyLatenciesMs.shift();
      if (prepared) {
        prepared.rendered = { report, origin: event.origin };
        if (!prepared.settled) {
          prepared.settled = true;
          prepared.finish('ready');
        }
        return true;
      }
      if (syncing) {
        syncing.rendered = { report, origin: event.origin };
        if (!syncing.promoted) {
          this.replayPending(syncing);
          return true;
        }
      }
      if (slot === this.standby) this.promote(slot);
      else if (newlyConfirmed) this.syncPointerCapture(slot, this.capturePointer);
      if (wasLoading) this.emitStatus(slot);
      if (syncing) this.replayPending(syncing);
      this.callbacks.onRendered(report, event.origin);
    }
    return true;
  }

  private activeDocumentReady(): boolean {
    return (
      !this.preview &&
      this.active.renderConfirmed &&
      this.active.attempt?.phase !== 'failed' &&
      this.active.deckId === this.latest?.deckId &&
      this.active.desired?.revision === this.latest?.revision
    );
  }

  pointerSupported(): boolean {
    return this.activeDocumentReady() && this.active.pointerProtocol >= 1;
  }

  documentToken(): string | null {
    return this.active.token;
  }

  private postPointer(slot: NativeFrameSlot, data: object): void {
    slot.frame.contentWindow?.postMessage(data, this.origin.startsWith('http') ? this.origin : '*');
  }

  private syncPointerCapture(slot: NativeFrameSlot, enabled: boolean): void {
    if (!this.preview && slot.renderConfirmed && slot.pointerProtocol >= 1)
      this.postPointer(slot, { nativePointerCapture: enabled });
  }

  setPointerCapture(enabled: boolean): void {
    if (enabled === this.capturePointer) return;
    this.capturePointer = enabled;
    this.syncPointerCapture(this.active, enabled && this.pointerSupported());
  }

  replayPointer(event: NativePointerReplay): void {
    if (!this.pointerSupported()) return;
    const syncing = this.resyncing;
    if (syncing && (!syncing.promoted || syncing.waiting || syncing.pending.has(event.page))) {
      this.queueReplay(syncing.pending, event);
      if (!syncing.promoted) syncing.heldLive.push(event);
    } else this.postPointer(this.active, { nativePointerReplay: event });
  }

  private promote(slot: NativeFrameSlot): void {
    slot.generation++;
    const old = this.active;
    const focused = document.activeElement === old.frame;
    const id = old.frame.id;
    old.frame.removeAttribute('id');
    old.frame.classList.add('native-standby');
    old.frame.setAttribute('aria-hidden', 'true');
    old.frame.tabIndex = -1;
    slot.frame.id = id;
    slot.frame.classList.remove('native-standby');
    slot.frame.removeAttribute('aria-hidden');
    if (!this.preview) slot.frame.removeAttribute('tabindex');
    this.syncPointerCapture(old, false);
    this.active = slot;
    this.standby = old;
    this.updateAudienceFrame(slot);
    this.syncPointerCapture(slot, this.capturePointer);
    this.stats.swaps++;
    this.cancel(old);
    if (focused && !this.preview) slot.frame.focus();
  }
};

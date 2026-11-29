import {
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
  token: string | null;
  mount: string | null;
  desired: NativeSession | null;
  attempt: FrameAttempt | null;
  timer: number | null;
  sendingRevision: number | null;
  sentAt: number | null;
}

type Rendered = { report: NativeRenderedReport; origin: string };
type PendingReplay = Map<number, NativePointerReplay[]>;

interface Resync {
  slot: NativeFrameSlot;
  pending: PendingReplay;
  rendered: Rendered | null;
  waiting: { id: number; revision: number; generation: number; timer: number } | null;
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
  declare callbacks: Required<NativeFrameCallbacks>;
  declare preview: boolean;
  declare active: NativeFrameSlot;
  declare standby: NativeFrameSlot | null;
  declare latest: NativeSession | null;
  private readonly role: NativeFrameRole;
  private attemptId = 0;
  private mountId = 0;
  private capturePointer = false;
  private resyncing: Resync | null = null;
  private deferredReplay: PendingReplay | null = null;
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
    }: { origin: string; decks?: NativeDeck[] } & NativeFrameCallbacks,
  ) {
    this.origin = origin;
    this.decks = decks ?? [];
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
      token: null,
      mount: null,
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
    if (this.resyncing?.slot === slot && slot.token !== null) {
      this.discardResync();
      return;
    }
    const wasConfirmed = slot.renderConfirmed;
    this.resetDocument(slot);
    if (this.preparation?.slot === slot) this.preparation.rendered = null;
    if (slot === this.active) {
      this.deferredReplay = null;
      this.discardResync();
    }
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

  resyncSupported(): boolean {
    return this.pointerSupported() && this.active.pointerProtocol >= 2;
  }

  retry(): void {
    if (!this.latest) return;
    const target = this.sessionSlot(this.latest);
    if (target?.attempt?.phase === 'failed') this.reload();
  }

  reload(): void {
    if (!this.latest) return;
    this.discardResync();
    this.discardPreparation();
    const target = this.sessionSlot(this.latest) ?? this.active;
    this.navigate(target, this.latest);
  }

  resync(samples: NativePointerSample[]): void {
    this.discardResync();
    if (!this.latest || !this.resyncSupported() || this.preparation) return;
    const pending: PendingReplay = new Map();
    for (const sample of samples) this.queueReplay(pending, sample);
    const slot = this.spare();
    this.resyncing = { slot, pending, rendered: null, waiting: null };
    this.navigate(slot, this.latest);
  }

  discardResync(): void {
    const syncing = this.resyncing;
    if (!syncing) return;
    this.resyncing = null;
    if (syncing.waiting) window.clearTimeout(syncing.waiting.timer);
    this.clearSlot(syncing.slot);
  }

  private queueReplay(pending: PendingReplay, event: NativePointerReplay): void {
    const samples = pending.get(event.page);
    if (samples) samples.push(event);
    else pending.set(event.page, [event]);
  }

  private sendReplayLog(slot: NativeFrameSlot, pending: PendingReplay, page: number): number {
    const id = ++this.replayId;
    const samples = pending.get(page) ?? [];
    pending.delete(page);
    this.postPointer(slot, { nativePointerReplayLog: { id, samples } });
    return id;
  }

  private replayStandby(syncing: Resync): void {
    const rendered = syncing.rendered;
    if (
      this.resyncing !== syncing ||
      syncing.waiting ||
      !rendered ||
      rendered.report.sessionRevision !== this.latest?.sessionRevision
    )
      return;
    const { slot } = syncing;
    const generation = slot.generation;
    const id = this.sendReplayLog(slot, syncing.pending, rendered.report.page);
    syncing.waiting = {
      id,
      revision: rendered.report.sessionRevision,
      generation,
      timer: window.setTimeout(() => {
        if (
          this.resyncing === syncing &&
          slot.generation === generation &&
          syncing.waiting?.id === id
        )
          this.discardResync();
      }, 5000),
    };
  }

  private replayed(syncing: Resync, id: number): void {
    if (
      this.resyncing !== syncing ||
      syncing.waiting?.id !== id ||
      syncing.waiting.generation !== syncing.slot.generation
    )
      return;
    const { revision, timer } = syncing.waiting;
    window.clearTimeout(timer);
    syncing.waiting = null;
    const rendered = syncing.rendered;
    if (revision !== this.latest?.sessionRevision) {
      this.replayStandby(syncing);
      return;
    }
    if (!rendered) return;
    this.resyncing = null;
    this.promote(syncing.slot);
    this.deferredReplay = syncing.pending;
    this.replayDeferred(rendered.report.page);
    this.callbacks.onRendered(rendered.report, rendered.origin);
  }

  private replayDeferred(page: number): void {
    const pending = this.deferredReplay;
    if (pending?.has(page)) this.sendReplayLog(this.active, pending, page);
    if (pending?.size === 0) this.deferredReplay = null;
  }

  update(state: NativeSession): void {
    if (this.latest && state.sessionRevision < this.latest.sessionRevision) return;
    if (this.latest?.deckId !== state.deckId || this.latest.revision !== state.revision)
      this.discardResync();
    this.latest = { ...state };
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
      if (this.resyncing) {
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
        slot !== this.resyncing?.slot &&
        slot.deckId === state.deckId &&
        slot.desired?.revision === state.revision,
    );
  }

  private navigate(target: NativeFrameSlot, state: NativeSession): void {
    const invalidateActive = target === this.active && target.desired !== null;
    this.cancel(target);
    target.deckId = state.deckId;
    target.awaitingLoad = true;
    target.mount = `${Date.now()}-${++this.mountId}-${Math.random().toString(36).slice(2)}`;
    target.desired = state;
    const query = new URLSearchParams({
      clicks: String(state.clickIndex),
      embedded: 'true',
      nativeMount: target.mount,
      nativeProtocol: '1',
      nativeParentOrigin: location.origin,
    });
    if (this.decks.find((deck) => deck.id === state.deckId)?.playback?.kind === 'revision-query')
      query.set('revision', state.revision);
    if (this.preview) query.set('nativePreview', 'true');
    target.frame.src = `${this.origin}/${state.deckId.split('/').map(encodeURIComponent).join('/')}/${state.page}?${query}`;
    this.beginAttempt(target);
    if (invalidateActive && !this.preview) this.callbacks.onInvalidated(this.role);
  }

  cancel(slot: NativeFrameSlot): void {
    slot.attempt = null;
    this.resetDocument(slot);
    slot.desired = null;
    slot.mount = null;
    if (slot === this.active) this.deferredReplay = null;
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
    this.resetDocument(slot);
    if (this.resyncing?.slot === slot) {
      this.discardResync();
      return;
    }
    if (this.preparation?.slot === slot) {
      this.preparation.rendered = null;
      if (!this.preparation.settled) {
        this.preparation.settled = true;
        this.preparation.finish('failed');
      }
      return;
    }
    if (slot === this.active) {
      this.deferredReplay = null;
      this.discardResync();
      if (wasConfirmed && !this.preview) this.callbacks.onInvalidated(this.role);
    }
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
    if (this.resyncing?.slot === slot && (ready.pointerProtocol ?? 0) < 2) {
      this.discardResync();
      return;
    }
    slot.token = ready.documentToken;
    slot.pointerProtocol = ready.pointerProtocol ?? 0;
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
    if (data.nativePointerReplayed && syncing && data.documentToken === slot.token) {
      this.replayed(syncing, data.nativePointerReplayed);
      return true;
    }
    if (data.nativeRendered) {
      const report = data.nativeRendered;
      const desired = slot.desired;
      if (
        slot.token === null ||
        slot.sentAt === null ||
        report.documentToken !== slot.token ||
        !report.loaded ||
        report.deckId !== desired.deckId ||
        report.page !== desired.page ||
        report.clickIndex !== desired.clickIndex ||
        report.sessionRevision !== desired.sessionRevision ||
        report.sessionRevision !== expected?.sessionRevision
      )
        return true;
      if (
        this.decks.find((deck) => deck.id === desired.deckId)?.playback?.kind === 'revision-query'
      ) {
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
        this.replayStandby(syncing);
        return true;
      }
      if (slot === this.standby) this.promote(slot);
      else if (newlyConfirmed) this.syncPointerCapture(slot, this.capturePointer);
      if (wasLoading) this.emitStatus(slot);
      this.replayDeferred(report.page);
      this.callbacks.onRendered(report, event.origin);
    }
    return true;
  }

  private activeDocumentReady(): boolean {
    return (
      !this.preview &&
      this.active.renderConfirmed &&
      this.active.deckId === this.latest?.deckId &&
      this.active.desired?.revision === this.latest?.revision
    );
  }

  pointerSupported(): boolean {
    return this.activeDocumentReady() && this.active.pointerProtocol >= 1;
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
    if (this.resyncing) this.queueReplay(this.resyncing.pending, event);
    else if (this.deferredReplay?.has(event.page)) this.queueReplay(this.deferredReplay, event);
    else this.postPointer(this.active, { nativePointerReplay: event });
  }

  private promote(slot: NativeFrameSlot): void {
    this.deferredReplay = null;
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

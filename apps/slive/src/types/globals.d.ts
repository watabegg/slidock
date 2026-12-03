import type { DeckSwitch, PresenterWindowState, ResizeEdge, SlideshowState } from '../contract';
import type {
  NativeTheme as ContractNativeTheme,
  NativePreferences as ContractNativePreferences,
  NativeBridgeDiagnostic as ContractNativeBridgeDiagnostic,
  NativeBridgeFailure as ContractNativeBridgeFailure,
  NativeBridgeReady as ContractNativeBridgeReady,
  NativeClickElement as ContractNativeClickElement,
  ValidatedNativeDeck as ContractNativeDeck,
  NativeFrameState as ContractNativeFrameState,
  NativeNavigationAction as ContractNativeNavigationAction,
  NativePointerSample as ContractNativePointerSample,
  NativePointerReplay as ContractNativePointerReplay,
  NativeRenderedReport as ContractNativeRenderedReport,
} from '@slidock/protocol/contracts';

declare global {
  type NativeTheme = ContractNativeTheme;
  type NativePreferences = ContractNativePreferences;
  type NativeNavigationAction = ContractNativeNavigationAction;
  type NativeDeck = ContractNativeDeck;
  type NativeFrameState = ContractNativeFrameState;
  type NativeBridgeReady = ContractNativeBridgeReady;
  type NativeBridgeFailure = ContractNativeBridgeFailure;
  type NativeBridgeDiagnostic = ContractNativeBridgeDiagnostic;
  type NativeClickElement = ContractNativeClickElement;
  type NativeRenderedReport = ContractNativeRenderedReport;

  type NativePointerSample = ContractNativePointerSample;
  type NativePointerReplay = ContractNativePointerReplay;

  interface NativePointerForward extends NativePointerSample {
    deckId: string;
    epoch: number;
    seq: number;
  }

  type NativePointerResync = (NativePointerResyncChunk | { cancelResync: true }) &
    NativeResyncRequest & {
      epoch: number;
      seq: number;
    };

  interface NativePointerResyncChunk {
    index: number;
    count: number;
    samples: NativePointerSample[];
  }

  interface NativeResyncRequest {
    requestId: number;
    documentToken: string;
    deckId: string;
    revision: string;
  }

  interface NativePointerResyncOutcome extends NativeResyncRequest {
    result: 'promoted' | 'completed' | 'failed' | 'cancelled' | 'unsupported';
  }

  type NativeFrameRole = 'presenter' | 'audience';

  interface NativeFrameAttempt {
    deckId: string;
    revision: string;
    sessionRevision: number;
    attemptId: number;
  }

  interface NativeFrameStatus extends NativeFrameAttempt {
    role: NativeFrameRole;
    phase: 'loading' | 'ready' | 'failed';
  }

  type NativeActionKind = NativeNavigationAction | 'toggleTimer' | 'resetTimer' | 'selectDeck';

  type NativeAction =
    | { kind: NativeNavigationAction | 'toggleTimer' | 'resetTimer' }
    | { kind: 'selectDeck'; value: string };

  interface NativeTimer {
    elapsedMs: number;
    startedAt: number | null;
  }

  interface NativeSession {
    deckId: string;
    revision: string;
    page: number;
    clickIndex: number;
    blackout: boolean;
    sessionRevision: number;
    timer: NativeTimer;
  }

  interface NativeTransitionInput {
    source: string;
    sequence: number;
    editing: boolean;
    action: NativeAction;
  }

  interface NativeSnapshot {
    session: NativeSession;
    deckSwitch: DeckSwitch;
    decks: NativeDeck[];
    viewerOrigin: string;
    viewerBasePath: string;
    playerSchemaVersion: 1 | 2 | 3;
    notesAvailable: boolean;
    notesMode: 'markdown' | 'sidecar';
    sourceOrigin: string | null;
    sourceBasePath: string | null;
  }

  interface NativeNoteView {
    text: string;
    revision: string;
    page: number;
    deckId: string;
    sourceChanged: boolean;
  }

  interface NativeDisplay {
    index: number;
    name: string | null;
    width: number;
    height: number;
    x: number;
    y: number;
    scale: number;
  }

  interface NativeCommandMap {
    setup_connect: { args: { url: string }; result: void };
    settings_get: { args: undefined; result: NativePreferences };
    settings_theme: { args: { theme: NativeTheme }; result: void };
    settings_resync: { args: { enabled: boolean }; result: void };
    settings_connect: { args: { connection: 'local' | 'web'; url: string }; result: void };
    settings_restart: { args: undefined; result: void };
    catalog_page: { args: { cursor: string | null }; result: string };
    snapshot: { args: undefined; result: NativeSnapshot };
    transition: { args: { input: NativeTransitionInput }; result: NativeSession };
    pointer_forward: { args: { input: NativePointerForward }; result: boolean };
    pointer_resync: { args: { input: NativePointerResync }; result: boolean };
    pointer_resync_result: { args: { input: NativePointerResyncOutcome }; result: void };
    read_notes: { args: { deckId: string; page: number }; result: NativeNoteView };
    save_notes: {
      args: { deckId: string; page: number; expectedRevision: string; text: string };
      result: string;
    };
    qa_reopen_notes: { args: { deckId: string; page: number }; result: NativeNoteView };
    qa_audience_next: { args: undefined; result: void };
    qa_control_url: { args: undefined; result: string };
    viewer_ready: { args: { report: Record<string, unknown> }; result: void };
    viewer_status: {
      args: { attempt: NativeFrameAttempt; phase: NativeFrameStatus['phase'] };
      result: void;
    };
    viewer_retry: { args: { role: NativeFrameRole; attempt: NativeFrameAttempt }; result: void };
    viewer_reload: { args: { deckId: string; revision: string }; result: boolean };
    capture: {
      args: { label: 'audience' | 'presenter'; name: string; focus?: boolean };
      result: string | void;
    };
    displays: { args: undefined; result: NativeDisplay[] };
    audience_exit_fullscreen: { args: undefined; result: void };
    deck_switch_request: { args: { deckId: string }; result: DeckSwitch };
    deck_switch_report: { args: { requestId: number; outcome: 'ready' | 'failed' }; result: void };
    slideshow_get: { args: undefined; result: SlideshowState };
    slideshow_apply: {
      args: { displayIndex: number | null; fullscreen: boolean };
      result: SlideshowState;
    };
    slideshow_swap: { args: undefined; result: SlideshowState };
    slideshow_end: { args: undefined; result: SlideshowState };
    presenter_window_get: { args: undefined; result: PresenterWindowState };
    presenter_window_minimize: { args: undefined; result: void };
    presenter_window_toggle_maximize: { args: undefined; result: void };
    presenter_window_start_resize: { args: { edge: ResizeEdge }; result: void };
    app_exit: { args: undefined; result: void };
  }

  type NativeTauriInvoke = <Command extends keyof NativeCommandMap>(
    command: Command,
    ...args: NativeCommandMap[Command]['args'] extends undefined
      ? []
      : [args: NativeCommandMap[Command]['args']]
  ) => Promise<NativeCommandMap[Command]['result']>;

  interface NativeTauriEvent<Payload> {
    event: string;
    id: number;
    payload: Payload;
  }

  interface NativeEvents {
    session: NativeSession;
    appearance: NativeTheme;
    'deck-switch': DeckSwitch;
    'slideshow-state': SlideshowState;
    'pointer-forward': NativePointerForward | NativePointerResync;
    'pointer-resync-result': NativePointerResyncOutcome;
    'frame-status': NativeFrameStatus;
    'frame-retry': NativeFrameAttempt;
    'frame-reload': Pick<NativeSession, 'deckId' | 'revision'>;
    'qa-audience-rendered': Pick<NativeRenderedReport, 'sessionRevision' | 'documentToken'>;
    'presenter-window-state': PresenterWindowState;
    'presenter-close-requested': null;
  }

  type NativeTauriListen = <Event extends keyof NativeEvents>(
    event: Event,
    handler: (event: NativeTauriEvent<NativeEvents[Event]>) => void,
  ) => Promise<() => void>;

  interface NativeFrameStats {
    documentLoads: number;
    swaps: number;
    acknowledgements: number;
    documentTokens: string[];
    readyLatenciesMs: number[];
  }

  interface NativeFrameCallbacks {
    onRendered?: (report: NativeRenderedReport, origin: string) => void;
    onEscape?: () => void;
    onPointer?: (sample: NativePointerSample) => void;
    onInput?: (action: NativeNavigationAction) => void;
    onDiagnostic?: (diagnostic: NativeBridgeDiagnostic, origin: string) => void;
    onError?: (message: string) => void;
    onInvalidated?: (role: NativeFrameRole) => void;
    onStatus?: (status: NativeFrameStatus) => void;
    onResyncOutcome?: (outcome: NativePointerResyncOutcome) => void;
  }

  interface NativeFrameControllerInstance {
    readonly stats: NativeFrameStats;
    update(state: NativeSession): void;
    setAudienceVisible(visible: boolean): void;
    retry(): void;
    reload(): void;
    prepare(state: NativeSession): Promise<'ready' | 'failed' | 'cancelled'>;
    discardPreparation(): void;
    setPointerCapture(enabled: boolean): void;
    replayPointer(event: NativePointerReplay): void;
    documentToken(): string | null;
    pointerSupported(): boolean;
    resyncSupported(): boolean | undefined;
    resync(request: NativeResyncRequest, samples: NativePointerSample[]): void;
    discardResync(request?: NativeResyncRequest): void;
    message(event: MessageEvent<unknown>): boolean;
  }

  type NativeDraft = { text: string; view: NativeNoteView };

  interface NativePoc {
    action(kind: NativeActionKind, value?: string): Promise<void>;
    invoke: NativeTauriInvoke;
    getState(): NativeSession;
    getDrafts(): Record<string, NativeDraft>;
    rendered: Map<string, NativeRenderedReport>;
    getOrigin(): string;
    getFrameDocumentToken(id: 'deck' | 'next-preview'): string | null;
    toggleForwarding(): void;
    forwarding(): boolean;
    resyncEnabled(): boolean;
    setResync(enabled: boolean): Promise<void>;
    frames: NativeFrameControllerInstance;
  }

  interface Window {
    __TAURI__: {
      core: { invoke: NativeTauriInvoke };
      event: { listen: NativeTauriListen };
    };
    NativeFrameController: new (
      frame: HTMLIFrameElement,
      options: { origin: string; basePath: string; decks: NativeDeck[] } & NativeFrameCallbacks,
    ) => NativeFrameControllerInstance;
    __nativePoc?: NativePoc;
  }
}

export {};

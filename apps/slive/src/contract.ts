export type UiErrorCode =
  | 'forbidden'
  | 'invalid_request'
  | 'busy'
  | 'unavailable'
  | 'note_missing'
  | 'note_read_failed'
  | 'note_invalid'
  | 'note_save_failed'
  | 'note_conflict'
  | 'note_metadata_failed'
  | 'deck_load_failed'
  | 'deck_timeout'
  | 'display_failed'
  | 'window_failed';
export type UiError = { code: UiErrorCode };

export type DeckSwitch =
  | { kind: 'idle'; requestId: number }
  | {
      kind: 'pending';
      requestId: number;
      deckId: string;
      candidate: NativeSession;
      requiredRoles: ('presenter' | 'audience')[];
    }
  | { kind: 'failed'; requestId: number; deckId: string; error: UiError };

export type SlideshowPhase = 'hidden' | 'checking' | 'confirmed' | 'unconfirmed';
export type SlideshowState = {
  revision: number;
  phase: SlideshowPhase;
  /** 最後に適用した指定。起動後と終了後は null */
  request: { displayIndex: number | null; displayName: string | null; fullscreen: boolean } | null;
  /** ホストが読み返した値。取れないものは null */
  actual: {
    visible: boolean | null;
    fullscreen: boolean | null;
    displayIndex: number | null;
    displayName: string | null;
  };
  busy: 'apply' | 'swap' | 'end' | null;
  failedOperation?: 'apply' | 'swap' | 'end';
  error: UiError | null;
};

export type ResizeEdge =
  | 'North'
  | 'South'
  | 'East'
  | 'West'
  | 'NorthEast'
  | 'NorthWest'
  | 'SouthEast'
  | 'SouthWest';
export type PresenterWindowState = {
  platform: 'linux' | 'windows' | 'other';
  maximized: boolean;
  fullscreen: boolean;
  edgeResize: boolean;
};

export type NextPreview =
  | {
      kind: 'click' | 'page';
      page: number;
      clickIndex: number;
      clickTotal: number;
      status: 'loading' | 'ready' | 'failed';
    }
  | { kind: 'end' };

export type NoteState = {
  deckId: string;
  page: number;
  kind:
    | 'loading'
    | 'unavailable'
    | 'none'
    | 'read'
    | 'editing'
    | 'saving'
    | 'load-error'
    | 'save-error'
    | 'conflict';
  /** 表示する本文。下書きがあれば下書き */
  text: string;
  /** 未保存の下書きがある */
  dirty: boolean;
  sourceChanged: boolean;
  error: UiError | null;
};

export type DraftSummary = { page: number; status: 'dirty' | 'saving' | 'save-error' | 'conflict' };

export type LeaveState = {
  intent: 'library' | 'switch-deck' | 'connect' | 'close';
  pages: number[];
  saving: boolean;
  failedPage: number | null;
  slideshowContinues: boolean;
};

export type FrameHealth = 'ok' | 'loading' | 'failed';
export type ResyncState = 'off' | 'unknown' | 'ok' | 'unsupported' | 'failed' | 'overflow';

export type PresenterViewModel = {
  screen: 'library' | 'presenter';
  window: PresenterWindowState;
  /** 実際に表示できている資料。未選択なら null */
  deck: { id: string; title: string } | null;
  switching:
    | { kind: 'idle' }
    | { kind: 'pending'; targetTitle: string }
    | { kind: 'failed'; targetTitle: string; error: UiError };
  /** 資料切替以外の操作・描画の失敗 */
  alert: UiError | null;
  frame: { presenter: FrameHealth; audience: FrameHealth };
  resync: { state: ResyncState };
  page: number;
  pages: number;
  clickIndex: number;
  clickTotal: number;
  next: NextPreview;
  timerRunning: boolean;
  /** スライドショーが可視で、かつ session.blackout が真 */
  blackout: boolean;
  slideshow: SlideshowState;
  displays: NativeDisplay[];
  can: {
    previous: boolean;
    next: boolean;
    blackout: boolean;
    timer: boolean;
    startSlideshow: boolean;
    swapSlideshow: boolean;
    endSlideshow: boolean;
    editNote: boolean;
    /** 資料を開いていて、切替中でなく、forwarding.supported */
    forwarding: boolean;
  };
  /** スライドショーへの操作の反映 */
  forwarding: {
    /** 切替ボタンの状態。既定 true */
    on: boolean;
    /** 表示中の資料の bridge が pointerProtocol 1 を返した */
    supported: boolean;
  };
  note: NoteState;
  /** 現在ページ以外の下書き。ページ昇順 */
  drafts: DraftSummary[];
  leave: LeaveState | null;
  notesMode: 'markdown' | 'sidecar';
};

export type LibraryCard = {
  deckId: string;
  title: string;
  thumbnailUrl: string | null;
  description: string;
  author: string;
  date: string;
  pages: number;
};
export type LibraryViewModel = {
  status: 'loading' | 'ready' | 'error';
  categories: { key: string | null; label: string; count: number; current: boolean }[];
  groups: { key: string; label: string; cards: LibraryCard[] }[];
  /** 現在の資料（戻ったときのフォーカス先） */
  selectedDeckId: string | null;
  /** 開く処理中の資料 */
  openingDeckId: string | null;
};

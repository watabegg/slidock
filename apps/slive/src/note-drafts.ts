import type { DraftSummary, NoteState, UiError } from './contract';

type Draft = NativeDraft & { status: DraftSummary['status']; error: UiError | null };
type NotePort = {
  read(deckId: string, page: number): Promise<NativeNoteView>;
  save(args: NativeCommandMap['save_notes']['args']): Promise<string>;
  error(cause: unknown): UiError;
  changed(): void;
};

const key = (id: string, page: number): string => `${id}:${page}`;

export class NoteDrafts {
  private location = { deckId: '', page: 1, generation: 0 };
  private loaded: NativeNoteView | null = null;
  private drafts = new Map<string, Draft>();
  private unloaded: NoteState['kind'] = 'unavailable';
  private loadError: UiError | null = null;
  private editing = false;
  private saving: Promise<number | null> | null = null;

  constructor(
    private readonly port: NotePort,
    private readonly mode: 'markdown' | 'sidecar',
    private readonly available: boolean,
  ) {}

  get state(): NoteState {
    const { deckId, page } = this.location;
    const draft = this.drafts.get(key(deckId, page));
    const view = draft?.view ?? this.loaded;
    const kind = !view
      ? this.unloaded
      : !this.editing
        ? 'read'
        : draft?.status === 'saving' ||
            draft?.status === 'save-error' ||
            draft?.status === 'conflict'
          ? draft.status
          : 'editing';
    return {
      deckId,
      page,
      kind,
      text: draft?.text ?? view?.text ?? '',
      dirty: draft !== undefined,
      sourceChanged: view?.sourceChanged ?? false,
      error: this.editing ? (draft?.error ?? null) : this.loadError,
    };
  }

  async show(deckId: string, page: number, retry = false): Promise<void> {
    if (this.location.deckId === deckId && this.location.page === page && !retry) return;
    const generation = this.location.generation + 1;
    this.location = { deckId, page, generation };
    this.editing = false;
    this.loadError = null;
    this.loaded = null;
    const k = key(deckId, page);
    if (!this.available || this.drafts.has(k)) {
      this.unloaded = 'unavailable';
      this.port.changed();
      return;
    }
    this.unloaded = 'loading';
    this.port.changed();
    try {
      const view = await this.port.read(deckId, page);
      if (this.location.generation !== generation) return;
      this.loaded = view;
    } catch (cause) {
      if (this.location.generation !== generation) return;
      const error = this.port.error(cause);
      this.unloaded = error.code === 'note_missing' ? 'none' : 'load-error';
      this.loadError = error.code === 'note_missing' ? null : error;
    }
    this.port.changed();
  }

  edit(): void {
    if (this.state.kind !== 'read') return;
    this.editing = true;
    const draft = this.drafts.get(key(this.location.deckId, this.location.page));
    if (draft && draft.status !== 'saving') {
      draft.status = 'dirty';
      draft.error = null;
    }
    this.port.changed();
  }

  endEdit(): void {
    if (!this.editing) return;
    this.editing = false;
    this.port.changed();
  }

  input(text: string): void {
    if (!this.editing) return;
    const k = key(this.location.deckId, this.location.page);
    const draft = this.drafts.get(k);
    const view = draft?.view ?? this.loaded;
    if (!view) return;
    if (text === view.text && draft?.status !== 'saving') {
      this.loaded = view;
      this.drafts.delete(k);
    } else {
      this.drafts.set(k, {
        text,
        view,
        status: draft?.status ?? 'dirty',
        error: draft?.error ?? null,
      });
    }
    this.port.changed();
  }

  summaries(deckId: string, exceptPage?: number): DraftSummary[] {
    return [...this.drafts.values()]
      .filter(({ view }) => view.deckId === deckId && view.page !== exceptPage)
      .map(({ view, status }) => ({ page: view.page, status }))
      .sort((left, right) => left.page - right.page);
  }

  deckIds(): string[] {
    return [...new Set([...this.drafts.values()].map(({ view }) => view.deckId))];
  }

  snapshot(): Record<string, NativeDraft> {
    return Object.fromEntries(
      [...this.drafts].map(([k, { text, view }]) => [k, { text, view: { ...view } }]),
    );
  }

  async savePages(deckId: string, pages: number[]): Promise<number | null> {
    // A batch owns the writer until it has advanced each page or recorded a failure.
    while (this.saving) {
      const failed = await this.saving;
      if (failed !== null) return failed;
    }
    const saving = this.saveBatch(
      deckId,
      [...new Set(pages)].sort((a, b) => a - b),
    );
    this.saving = saving;
    try {
      return await saving;
    } finally {
      this.saving = null;
    }
  }

  private async saveBatch(deckId: string, pages: number[]): Promise<number | null> {
    for (const page of pages) {
      const k = key(deckId, page);
      const draft = this.drafts.get(k);
      if (!draft) continue;
      const { text, view } = draft;
      draft.status = 'saving';
      draft.error = null;
      this.port.changed();
      try {
        const revision = await this.port.save({
          deckId,
          page,
          text,
          expectedRevision: view.revision,
        });
        const saved = { ...view, revision, text, sourceChanged: false };
        const current = this.drafts.get(k)!;
        const showingPage = this.location.deckId === deckId && this.location.page === page;
        if (current.text === text) {
          this.drafts.delete(k);
          if (showingPage) this.editing = false;
        } else {
          current.view = saved;
          current.status = 'dirty';
        }
        if (showingPage) this.loaded = saved;
        if (this.mode === 'markdown') {
          for (const other of this.drafts.values()) {
            if (other.view.deckId === deckId && other.view.revision === view.revision)
              other.view = { ...other.view, revision };
          }
          if (this.loaded?.deckId === deckId && this.loaded.revision === view.revision)
            this.loaded = { ...this.loaded, revision };
          if (this.location.deckId === deckId && this.unloaded === 'loading' && !this.loaded)
            void this.show(deckId, this.location.page, true);
        }
      } catch (cause) {
        const error = this.port.error(cause);
        const current = this.drafts.get(k)!;
        current.status = error.code === 'note_conflict' ? 'conflict' : 'save-error';
        current.error = error;
        this.port.changed();
        return page;
      }
      this.port.changed();
    }
    return null;
  }
}

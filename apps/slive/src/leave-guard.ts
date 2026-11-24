import type { LeaveState } from './contract';

type LeaveIntent = LeaveState['intent'];
type GuardPort = {
  pages(deckId: string): number[];
  save(deckId: string, pages: number[]): Promise<number | null>;
  visible(): boolean;
  deckIds(): string[];
  changed(): void;
};

export class LeaveGuard {
  state: LeaveState | null = null;
  private pending: { deckIds: string[]; leave: () => Promise<void>; done: () => void } | null =
    null;
  private running = false;

  constructor(private readonly port: GuardPort) {}

  async request(intent: LeaveIntent, deckId: string, leave: () => Promise<void>): Promise<void> {
    if (this.pending || this.running) return;
    const deckIds = intent === 'close' || intent === 'connect' ? this.port.deckIds() : [deckId];
    const pages = this.pages(deckIds);
    if (!pages.length) {
      this.running = true;
      try {
        await leave();
      } finally {
        this.running = false;
      }
      return;
    }
    return new Promise<void>((done) => {
      this.pending = { deckIds, leave, done };
      this.state = {
        intent,
        pages,
        saving: false,
        failedPage: null,
        slideshowContinues: intent === 'library' && this.port.visible(),
      };
      this.port.changed();
    });
  }

  async confirm(): Promise<void> {
    const state = this.state;
    const pending = this.pending;
    if (!state || !pending || state.saving) return;
    state.saving = true;
    state.failedPage = null;
    this.port.changed();
    let failed: number | null = null;
    for (const deckId of pending.deckIds) {
      let pages = this.port.pages(deckId);
      while (pages.length) {
        failed = await this.port.save(deckId, pages);
        if (failed !== null) break;
        pages = this.port.pages(deckId);
      }
      if (failed !== null) break;
    }
    if (failed === null) {
      await this.finish(true);
    } else {
      state.saving = false;
      state.pages = this.pages(pending.deckIds);
      state.failedPage = failed;
      this.port.changed();
    }
  }

  cancel(): void {
    if (!this.state?.saving) void this.finish(false);
  }

  async skip(): Promise<void> {
    const state = this.state;
    if (
      state !== null &&
      (state.intent === 'library' || state.intent === 'close') &&
      state.failedPage !== null &&
      !state.saving
    )
      await this.finish(true);
  }

  private pages(deckIds: string[]): number[] {
    return deckIds.flatMap((id) => this.port.pages(id)).sort((left, right) => left - right);
  }

  private async finish(proceed: boolean): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    this.running = true;
    this.state = null;
    this.pending = null;
    this.port.changed();
    try {
      if (proceed) await pending.leave();
    } finally {
      this.running = false;
      pending.done();
    }
  }
}

type Scope = Pick<NativeSession, 'deckId' | 'page' | 'clickIndex'>;
type ScopedSample = NativePointerSample & Pick<Scope, 'deckId'>;

export function samePointerScope(a: Scope, b: Scope): boolean {
  return a.deckId === b.deckId && a.page === b.page && a.clickIndex === b.clickIndex;
}

export function slidePoint(width: number, height: number, ratio: number, u: number, v: number) {
  if (
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(ratio) ||
    ratio <= 0 ||
    u < 0 ||
    u > 1 ||
    v < 0 ||
    v > 1
  )
    return null;
  const w = Math.min(width, height * ratio);
  const h = w / ratio;
  return { x: (width - w) / 2 + u * w, y: (height - h) / 2 + v * h, w, h };
}

const idleSample = { u: 0, v: 0, w: 1, h: 1, button: -1, buttons: 0, mods: 0 };

type ResyncResult = 'sent' | 'refused' | 'interrupted';
type ResyncChunk = NativePointerResyncChunk & Pick<Scope, 'deckId'>;
type ResyncCancel = { cancelResync: true } & Pick<Scope, 'deckId'>;
const chunkSize = 2_000;

export class ForwardSender {
  private epoch = Date.now();
  private seq = 0;
  private sending = false;
  private drag: ScopedSample | undefined;
  private queue: (ScopedSample | ResyncChunk | ResyncCancel)[] = [];
  private finishResync: ((result: ResyncResult) => void) | undefined;

  private readonly send: (input: NativePointerForward) => Promise<boolean>;
  private readonly sendResync: (input: NativePointerResync) => Promise<boolean>;

  constructor(
    send: (input: NativePointerForward) => Promise<boolean>,
    sendResync: (input: NativePointerResync) => Promise<boolean>,
  ) {
    this.send = send;
    this.sendResync = sendResync;
  }

  sample(sample: NativePointerSample, scope: Scope): void {
    if (sample.page !== scope.page || sample.clickIndex !== scope.clickIndex) return;
    const input = { ...sample, deckId: scope.deckId };
    if (input.kind === 'down') this.drag = input;
    if (input.kind === 'up' || input.kind === 'cancel') this.drag = undefined;
    const last = this.queue.at(-1);
    if (input.kind === 'move' && last && 'kind' in last && last.kind === 'move')
      this.queue[this.queue.length - 1] = input;
    else this.queue.push(input);
    void this.drain();
  }

  reset(scope?: Scope): void {
    this.queue.length = 0;
    this.completeResync('interrupted');
    this.drag = undefined;
    this.epoch++;
    this.seq = 0;
    if (scope)
      this.sample(
        { ...idleSample, page: scope.page, clickIndex: scope.clickIndex, kind: 'leave' },
        scope,
      );
  }

  resync(samples: NativePointerSample[], scope: Scope): Promise<ResyncResult> {
    this.reset(scope);
    return new Promise((resolve) => {
      this.finishResync = resolve;
      const count = Math.max(1, Math.ceil(samples.length / chunkSize));
      for (let index = 0; index < count; index++) {
        this.queue.push({
          deckId: scope.deckId,
          index,
          count,
          samples: samples.slice(index * chunkSize, (index + 1) * chunkSize),
        });
      }
      void this.drain();
    });
  }

  cancelResync(deckId: string): void {
    this.queue = this.queue.filter((entry) => !('samples' in entry));
    this.completeResync('interrupted');
    this.queue.unshift({ deckId, cancelResync: true });
    void this.drain();
  }

  private completeResync(result: ResyncResult): void {
    const finish = this.finishResync;
    this.finishResync = undefined;
    finish?.(result);
  }

  cancelDrag(): void {
    if (this.drag) this.sample({ ...this.drag, kind: 'cancel', button: -1, buttons: 0 }, this.drag);
  }

  private async drain(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      for (let input = this.queue.shift(); input; input = this.queue.shift()) {
        // The command can fail during shutdown. Later releases and resets still need to drain.
        const order = { epoch: this.epoch, seq: ++this.seq };
        if ('samples' in input) {
          const sent = await this.sendResync({ ...input, ...order }).catch(() => false);
          if (order.epoch !== this.epoch) continue;
          if (!sent) {
            this.queue = this.queue.filter((entry) => !('samples' in entry));
            this.completeResync('refused');
          } else if (input.index === input.count - 1) {
            this.completeResync('sent');
          }
        } else if ('cancelResync' in input) {
          await this.sendResync({ ...input, ...order }).catch(() => false);
        } else {
          await this.send({ ...input, ...order }).catch(() => false);
        }
      }
    } finally {
      this.sending = false;
    }
  }
}

interface ReceiverDeps {
  replay: (event: NativePointerReplay) => void;
  resync: (samples: NativePointerSample[]) => void;
  cancelResync: () => void;
  show: (x: number, y: number) => void;
  hide: () => void;
  viewport: () => { width: number; height: number };
}

export class ForwardReceiver {
  private epoch = -1;
  private seq: number | undefined;
  private assembly: { index: number; count: number; samples: NativePointerSample[] } | undefined;
  private readonly deps: ReceiverDeps;

  constructor(deps: ReceiverDeps) {
    this.deps = deps;
  }

  reset(scope: Scope): void {
    this.seq = undefined;
    this.assembly = undefined;
    this.deps.cancelResync();
    this.clearInteraction(scope);
  }

  private clearInteraction(scope: Scope): void {
    this.deps.replay({
      ...idleSample,
      page: scope.page,
      clickIndex: scope.clickIndex,
      kind: 'reset',
    });
    this.deps.hide();
  }

  receive(
    input: NativePointerForward | NativePointerResync,
    state: Scope & { blackout: boolean },
  ): void {
    if (
      ('kind' in input ? !samePointerScope(input, state) : input.deckId !== state.deckId) ||
      input.epoch < this.epoch ||
      (input.epoch === this.epoch && (this.seq === undefined || input.seq <= this.seq))
    )
      return;
    if (input.epoch > this.epoch || 'cancelResync' in input) {
      this.assembly = undefined;
      this.deps.cancelResync();
    }
    if (input.epoch > this.epoch) this.clearInteraction(state);
    this.epoch = input.epoch;
    this.seq = input.seq;

    if ('cancelResync' in input) return;
    if ('samples' in input) {
      if (input.index === 0) this.assembly = { index: 0, count: input.count, samples: [] };
      const assembly = this.assembly;
      if (!assembly || input.index !== assembly.index || input.count !== assembly.count) {
        this.assembly = undefined;
        return;
      }
      assembly.samples.push(...input.samples);
      if (++assembly.index === assembly.count) {
        this.assembly = undefined;
        this.deps.resync(assembly.samples);
      }
      return;
    }
    this.assembly = undefined;
    const { deckId: _deckId, epoch: _epoch, seq: _seq, ...sample } = input;
    if (sample.kind !== 'leave') this.deps.replay(sample);
    const { width, height } = this.deps.viewport();
    const point = slidePoint(width, height, sample.w / sample.h, sample.u, sample.v);
    if (state.blackout || !point || sample.kind === 'leave' || sample.kind === 'cancel')
      this.deps.hide();
    else this.deps.show(point.x, point.y);
  }
}

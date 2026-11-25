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

export class ForwardSender {
  private epoch = Date.now();
  private seq = 0;
  private sending = false;
  private drag: ScopedSample | undefined;
  private queue: ScopedSample[] = [];
  private readonly send: (input: NativePointerForward) => Promise<boolean>;

  constructor(send: (input: NativePointerForward) => Promise<boolean>) {
    this.send = send;
  }

  sample(sample: NativePointerSample, scope: Scope): void {
    if (sample.page !== scope.page || sample.clickIndex !== scope.clickIndex) return;
    const input = { ...sample, deckId: scope.deckId };
    if (input.kind === 'down') this.drag = input;
    if (input.kind === 'up' || input.kind === 'cancel') this.drag = undefined;
    if (input.kind === 'move' && this.queue.at(-1)?.kind === 'move')
      this.queue[this.queue.length - 1] = input;
    else this.queue.push(input);
    void this.drain();
  }

  reset(scope?: Scope): void {
    this.queue.length = 0;
    this.drag = undefined;
    this.epoch++;
    this.seq = 0;
    if (scope)
      this.sample(
        { ...idleSample, page: scope.page, clickIndex: scope.clickIndex, kind: 'leave' },
        scope,
      );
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
        await this.send({ ...input, epoch: this.epoch, seq: ++this.seq }).catch(() => false);
      }
    } finally {
      this.sending = false;
    }
  }
}

interface ReceiverDeps {
  replay: (event: NativePointerReplay) => void;
  show: (x: number, y: number) => void;
  hide: () => void;
  viewport: () => { width: number; height: number };
}

export class ForwardReceiver {
  private epoch = -1;
  private seq: number | undefined;
  private readonly deps: ReceiverDeps;

  constructor(deps: ReceiverDeps) {
    this.deps = deps;
  }

  reset(scope: Scope): void {
    this.seq = undefined;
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

  receive(input: NativePointerForward, state: Scope & { blackout: boolean }): void {
    if (
      !samePointerScope(input, state) ||
      input.epoch < this.epoch ||
      (input.epoch === this.epoch && (this.seq === undefined || input.seq <= this.seq))
    )
      return;
    if (input.epoch > this.epoch) this.clearInteraction(state);
    this.epoch = input.epoch;
    this.seq = input.seq;

    const { deckId: _deckId, epoch: _epoch, seq: _seq, ...sample } = input;
    if (sample.kind !== 'leave') this.deps.replay(sample);
    const { width, height } = this.deps.viewport();
    const point = slidePoint(width, height, sample.w / sample.h, sample.u, sample.v);
    if (state.blackout || !point || sample.kind === 'leave' || sample.kind === 'cancel')
      this.deps.hide();
    else this.deps.show(point.x, point.y);
  }
}

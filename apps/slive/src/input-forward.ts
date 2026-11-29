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
type ResyncChunk = NativePointerResyncChunk & NativeResyncRequest;
type ResyncCancel = { cancelResync: true } & NativeResyncRequest;
const chunkSize = 2_000;

export function sameResyncRequest(a: NativeResyncRequest, b: NativeResyncRequest): boolean {
  return (
    a.requestId === b.requestId &&
    a.documentToken === b.documentToken &&
    a.deckId === b.deckId &&
    a.revision === b.revision
  );
}

export class ForwardSender {
  private epoch = Date.now();
  private seq = 0;
  private sending = false;
  private drag: ScopedSample | undefined;
  private queue: (ScopedSample | ResyncChunk | ResyncCancel)[] = [];
  private delivery:
    | { request: NativeResyncRequest; finish: (result: ResyncResult) => void }
    | undefined;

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
    this.queue = this.queue.filter((entry) => !('kind' in entry));
    this.drag = undefined;
    this.epoch++;
    this.seq = 0;
    if (scope)
      this.sample(
        { ...idleSample, page: scope.page, clickIndex: scope.clickIndex, kind: 'leave' },
        scope,
      );
  }

  resync(
    request: NativeResyncRequest,
    samples: NativePointerSample[],
    scope: Scope,
  ): Promise<ResyncResult> {
    if (this.delivery) this.cancelResync(this.delivery.request);
    this.reset(scope);
    return new Promise((resolve) => {
      this.delivery = { request, finish: resolve };
      const count = Math.max(1, Math.ceil(samples.length / chunkSize));
      for (let index = 0; index < count; index++) {
        this.queue.push({
          ...request,
          index,
          count,
          samples: samples.slice(index * chunkSize, (index + 1) * chunkSize),
        });
      }
      void this.drain();
    });
  }

  cancelResync(request: NativeResyncRequest): void {
    if (this.delivery && sameResyncRequest(request, this.delivery.request)) {
      this.dropChunks(request);
      this.completeResync('interrupted');
    }
    this.queue.unshift({ ...request, cancelResync: true });
    void this.drain();
  }

  private dropChunks(request: NativeResyncRequest): void {
    this.queue = this.queue.filter(
      (entry) => !('samples' in entry) || !sameResyncRequest(request, entry),
    );
  }

  private completeResync(result: ResyncResult): void {
    const delivery = this.delivery;
    this.delivery = undefined;
    delivery?.finish(result);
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
          const delivery = this.delivery;
          const sent = await this.sendResync({ ...input, ...order }).catch(() => false);
          if (delivery !== this.delivery) continue;
          if (!sent) {
            this.dropChunks(input);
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
  resync: (request: NativeResyncRequest, samples: NativePointerSample[]) => void;
  cancelResync: (request: NativeResyncRequest) => void;
  outcome: (outcome: NativePointerResyncOutcome) => void;
  show: (x: number, y: number) => void;
  hide: () => void;
  viewport: () => { width: number; height: number };
}

export class ForwardReceiver {
  private epoch = -1;
  private seq = 0;
  private liveEpoch = -1;
  private resetEpoch = -1;
  private lastRequestId = 0;
  private assembly:
    | { request: NativeResyncRequest; index: number; count: number; samples: NativePointerSample[] }
    | undefined;
  private readonly deps: ReceiverDeps;

  constructor(deps: ReceiverDeps) {
    this.deps = deps;
  }

  reset(scope: Scope): void {
    this.resetEpoch = this.liveEpoch;
    this.clearInteraction(scope);
  }

  invalidate(scope: Scope, result: 'cancelled' | 'failed'): void {
    if (this.assembly) this.deps.outcome({ ...this.assembly.request, result });
    this.assembly = undefined;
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
    state: Scope & Pick<NativeSession, 'revision' | 'blackout'>,
  ): void {
    if (
      ('kind' in input
        ? !samePointerScope(input, state) || input.epoch <= this.resetEpoch
        : input.deckId !== state.deckId ||
          input.revision !== state.revision ||
          input.requestId < this.lastRequestId ||
          (this.assembly?.request.requestId === input.requestId &&
            !sameResyncRequest(this.assembly.request, input))) ||
      input.epoch < this.epoch ||
      (input.epoch === this.epoch && input.seq <= this.seq)
    )
      return;
    this.epoch = input.epoch;
    this.seq = input.seq;

    if (!('kind' in input)) {
      this.receiveResync(input);
      return;
    }
    if (input.epoch > this.liveEpoch) {
      this.liveEpoch = input.epoch;
      this.clearInteraction(state);
    }
    const { deckId: _deckId, epoch: _epoch, seq: _seq, ...sample } = input;
    if (sample.kind !== 'leave') this.deps.replay(sample);
    const { width, height } = this.deps.viewport();
    const point = slidePoint(width, height, sample.w / sample.h, sample.u, sample.v);
    if (state.blackout || !point || sample.kind === 'leave' || sample.kind === 'cancel')
      this.deps.hide();
    else this.deps.show(point.x, point.y);
  }

  private receiveResync(input: NativePointerResync): void {
    const { requestId, documentToken, deckId, revision } = input;
    const request = { requestId, documentToken, deckId, revision };
    if ('cancelResync' in input) {
      if (this.assembly && sameResyncRequest(this.assembly.request, request)) {
        this.assembly = undefined;
        this.deps.outcome({ ...request, result: 'cancelled' });
      } else this.deps.cancelResync(request);
      this.lastRequestId = Math.max(this.lastRequestId, requestId);
      return;
    }
    if (requestId > this.lastRequestId) {
      if (this.assembly) this.deps.outcome({ ...this.assembly.request, result: 'cancelled' });
      this.lastRequestId = requestId;
      this.assembly = { request, index: 0, count: input.count, samples: [] };
    }
    const assembly = this.assembly;
    if (!assembly || !sameResyncRequest(assembly.request, request)) return;
    if (input.index !== assembly.index || input.count !== assembly.count) {
      this.assembly = undefined;
      this.deps.outcome({ ...request, result: 'failed' });
      return;
    }
    assembly.samples.push(...input.samples);
    if (++assembly.index === assembly.count) {
      this.assembly = undefined;
      this.deps.resync(request, assembly.samples);
    }
  }
}

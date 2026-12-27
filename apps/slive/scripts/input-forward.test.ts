import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ForwardReceiver, ForwardSender, slidePoint } from '../src/input-forward.ts';

const scope = { deckId: 'deck', revision: 'v1', page: 1, clickIndex: 0, blackout: false };
const request = {
  deckId: scope.deckId,
  revision: scope.revision,
  documentToken: 'presenter-doc',
  requestId: 1,
};
const sample = (kind, fields = {}) => ({
  kind,
  u: 0.5,
  v: 0.5,
  w: 980,
  h: 552,
  button: 0,
  buttons: 0,
  mods: 0,
  page: 1,
  clickIndex: 0,
  ...fields,
});
const tick = () => new Promise(setImmediate);

test('sender runs only one invoke at a time and replaces only a trailing move', async () => {
  const sent = [];
  const complete = [];
  const sender = new ForwardSender((input) => {
    sent.push(input);
    return new Promise((resolve) => complete.push(resolve));
  });
  for (const item of [
    sample('down'),
    sample('move', { u: 0.6 }),
    sample('move', { u: 0.7 }),
    sample('wheel'),
    sample('move', { u: 0.8 }),
    sample('up'),
    sample('click'),
    sample('click', { clickIndex: 2 }),
  ])
    sender.sample(item, scope);
  assert.equal(sent.length, 1);
  for (let count = 0; count < 6; count++) {
    assert.equal(complete.length, 1);
    complete.shift()(true);
    await tick();
  }
  assert.deepEqual(
    sent.map(({ kind, u }) => [kind, u]),
    [
      ['down', 0.5],
      ['move', 0.7],
      ['wheel', 0.5],
      ['move', 0.8],
      ['up', 0.5],
      ['click', 0.5],
    ],
  );
  assert.deepEqual(
    sent.map(({ seq }) => seq),
    [1, 2, 3, 4, 5, 6],
  );
});

test('sender cancels an outside release and discards unsent input after reset', async () => {
  const sent = [];
  let resume;
  const sender = new ForwardSender((input) => {
    sent.push(input);
    if (sent.length === 1)
      return new Promise((resolve) => {
        resume = resolve;
      });
    return Promise.resolve(true);
  });
  sender.sample(sample('down'), scope);
  sender.sample(sample('up'), scope);
  sender.reset(scope);
  resume(true);
  await tick();
  assert.deepEqual(
    sent.map(({ kind }) => kind),
    ['down', 'leave'],
  );
  assert.equal(sent[1].epoch, sent[0].epoch + 1);
  assert.equal(sent[1].seq, 1);
  assert.equal(Object.hasOwn(sent[1], 'blackout'), false);
  sender.sample(sample('down'), scope);
  sender.cancelDrag();
  sender.cancelDrag();
  await tick();
  assert.deepEqual(
    sent.slice(2).map(({ kind, buttons }) => [kind, buttons]),
    [
      ['down', 0],
      ['cancel', 0],
    ],
  );
});

test('receiver rejects stale ordering and wrong scope but replays through blackout', () => {
  const replays = [];
  const dots = [];
  const receiver = new ForwardReceiver({
    replay: (event) => replays.push(event),
    cancelResync() {},
    show: (x, y) => dots.push([x, y]),
    hide: () => dots.push(null),
    viewport: () => ({ width: 960, height: 600 }),
  });
  const event = { ...sample('move'), epoch: 10, seq: 1, deckId: 'deck' };
  receiver.receive(event, scope);
  for (const stale of [
    event,
    { ...event, seq: 0 },
    { ...event, epoch: 9, seq: 50 },
    { ...event, epoch: 12, deckId: 'wrong' },
    { ...event, epoch: 12, page: 2 },
    { ...event, epoch: 12, clickIndex: 1 },
  ])
    receiver.receive(stale, scope);
  assert.deepEqual(
    replays.map(({ kind }) => kind),
    ['reset', 'move'],
  );
  assert.deepEqual(dots, [null, [480, 300]]);
  assert.equal(Object.hasOwn(replays[1], 'epoch'), false);
  receiver.receive({ ...event, seq: 2, kind: 'down' }, { ...scope, blackout: true });
  receiver.receive({ ...event, epoch: 11, kind: 'leave' }, scope);
  assert.deepEqual(
    replays.map(({ kind }) => kind),
    ['reset', 'move', 'down', 'reset'],
  );
  assert.equal(dots.at(-1), null);
});

test('receiver rejects a delayed click from the first visit after A → B → A', async () => {
  const sent = [];
  const sender = new ForwardSender(async (input) => {
    sent.push(input);
    return true;
  });
  const replays = [];
  const receiver = new ForwardReceiver({
    replay: ({ kind }) => replays.push(kind),
    cancelResync() {},
    show() {},
    hide() {},
    viewport: () => ({ width: 960, height: 600 }),
  });
  sender.sample(sample('move'), scope);
  sender.sample(sample('click'), scope);
  await tick();
  receiver.receive(sent[0], scope);

  const other = { ...scope, page: 2 };
  receiver.reset(scope);
  sender.reset(other);
  receiver.reset(other);
  sender.reset(scope);
  receiver.receive(sent[1], scope);
  assert.deepEqual(replays, ['reset', 'move', 'reset', 'reset']);

  sender.sample(sample('click'), scope);
  await tick();
  assert.ok(sent.at(-1).epoch > sent[1].epoch);
  receiver.receive(sent.at(-2), scope);
  receiver.receive(sent.at(-1), scope);
  assert.deepEqual(replays, ['reset', 'move', 'reset', 'reset', 'reset', 'click']);
});

test('cursor point accounts for a centered letterbox', () => {
  const point = slidePoint(960, 600, 980 / 552, 0, 0);
  assert.equal(point.x, 0);
  assert.equal(point.w, 960);
  assert.ok(Math.abs(point.y - 29.6) < 0.05);
  assert.ok(Math.abs(point.h - 540.7) < 0.05);
  assert.equal(slidePoint(960, 600, 980 / 552, -0.1, 0), null);
});

test('resync serializes a reset, bounded chunks and newly queued live input', async () => {
  const sent = [];
  const sender = new ForwardSender(
    async (input) => (sent.push(input), true),
    async (input) => (sent.push(input), true),
  );
  const history = Array.from({ length: 4_001 }, (_, i) => sample('click', { page: i + 1 }));
  const result = sender.resync(request, history, scope);
  sender.sample(sample('move'), scope);
  sender.sample(sample('move', { u: 0.6 }), scope);
  sender.sample(sample('click'), scope);
  assert.equal(await result, 'sent');
  await tick();
  assert.equal(sent[0].kind, 'leave');
  assert.deepEqual(
    sent.slice(1, 4).map(({ index, count, samples }) => [index, count, samples.length]),
    [
      [0, 3, 2000],
      [1, 3, 2000],
      [2, 3, 1],
    ],
  );
  assert.deepEqual(
    sent.slice(1, 4).flatMap(({ samples }) => samples),
    history,
  );
  assert.deepEqual(
    sent.slice(4).map(({ kind, u }) => [kind, u]),
    [
      ['move', 0.6],
      ['click', 0.5],
    ],
  );
  assert.deepEqual(
    sent.map(({ seq }) => seq),
    [1, 2, 3, 4, 5, 6],
  );
  assert.equal(new Set(sent.map(({ epoch }) => epoch)).size, 1);
});

for (const result of ['refused', 'interrupted']) {
  test(`a resync that is ${result} drops its unsent chunks and allows live input`, async () => {
    const live = [];
    const chunks = [];
    let finish;
    const sender = new ForwardSender(
      async (input) => (live.push(input), true),
      (input) => {
        if ('cancelResync' in input) return Promise.resolve(true);
        chunks.push(input);
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    const pending = sender.resync(request, Array(2_001).fill(sample('click')), scope);
    await tick();
    assert.equal(chunks.length, 1);
    if (result === 'interrupted') {
      sender.cancelResync(request);
      sender.reset(scope);
    }
    sender.sample(sample('click'), scope);
    finish(result !== 'refused');
    assert.equal(await pending, result);
    await tick();
    assert.equal(chunks.length, 1);
    assert.equal(live.at(-1).kind, 'click');
    assert.equal(live.at(-1).epoch - chunks[0].epoch, Number(result === 'interrupted'));
  });
}

test('cancelling a resync drops unsent history and keeps queued live input in the same epoch', async () => {
  const sent = [];
  let finishChunk;
  const sender = new ForwardSender(
    async (input) => (sent.push(input), true),
    (input) => {
      sent.push(input);
      if ('cancelResync' in input) return Promise.resolve(true);
      return new Promise((resolve) => {
        finishChunk = resolve;
      });
    },
  );
  const pending = sender.resync(request, Array(2_001).fill(sample('click')), scope);
  await tick();
  sender.sample(sample('down'), scope);
  sender.cancelResync(request);
  assert.equal(await pending, 'interrupted');
  sender.cancelDrag();
  finishChunk(true);
  await tick();
  assert.deepEqual(
    sent.map((input) => ('samples' in input ? 'chunk' : (input.kind ?? 'cancelResync'))),
    ['leave', 'chunk', 'cancelResync', 'down', 'cancel'],
  );
  assert.equal(new Set(sent.map(({ epoch }) => epoch)).size, 1);
});

test('sender keeps delivering the same request across an interaction epoch reset', async () => {
  const chunks = [];
  let finishFirst;
  const sender = new ForwardSender(
    async () => true,
    (input) => {
      chunks.push(input);
      if (chunks.length === 1)
        return new Promise((resolve) => {
          finishFirst = resolve;
        });
      return Promise.resolve(true);
    },
  );
  const delivery = sender.resync(request, Array(2_001).fill(sample('click')), scope);
  await tick();
  sender.reset({ ...scope, page: 2 });
  finishFirst(true);
  assert.equal(await delivery, 'sent');
  assert.equal(chunks[0].requestId, chunks[1].requestId);
  assert.equal(chunks[0].documentToken, chunks[1].documentToken);
  assert.equal(chunks[1].epoch, chunks[0].epoch + 1);
});

test('receiver assembles by request across epoch/scope changes and reports mismatched chunks', () => {
  const received = [];
  const cancelled = [];
  const outcomes = [];
  const receiver = new ForwardReceiver({
    resync: (scope, samples) => received.push([scope, samples]),
    cancelResync: (scope) => cancelled.push(scope.requestId),
    outcome: (outcome) => outcomes.push([outcome.requestId, outcome.result]),
    replay() {},
    show() {},
    hide() {},
    viewport: () => ({ width: 960, height: 600 }),
  });
  const deliver = (requestId, epoch, seq, index, overrides = {}) =>
    receiver.receive(
      {
        ...request,
        requestId,
        epoch,
        seq,
        index,
        count: 2,
        samples: [sample('click', { page: 2 + index })],
        ...overrides,
      },
      scope,
    );
  deliver(1, 1, 1, 0);
  deliver(1, 1, 2, 2);
  deliver(1, 1, 3, 1);
  deliver(2, 2, 1, 0);
  deliver(2, 2, 2, 1, { count: 3 });
  deliver(3, 3, 1, 0);
  receiver.reset(scope);
  deliver(3, 4, 1, 1, { documentToken: 'stale-doc' });
  deliver(3, 4, 2, 1, { revision: 'old' });
  deliver(3, 4, 3, 1);
  receiver.receive({ ...request, epoch: 4, seq: 4, cancelResync: true }, scope);
  receiver.receive({ ...request, requestId: 3, epoch: 4, seq: 5, cancelResync: true }, scope);
  deliver(4, 5, 1, 0);
  receiver.receive({ ...request, requestId: 4, epoch: 6, seq: 1, cancelResync: true }, scope);
  deliver(4, 6, 2, 1);
  deliver(5, 7, 1, 0);
  receiver.invalidate(scope, 'failed');
  deliver(5, 7, 2, 1);
  assert.deepEqual(received, [
    [{ ...request, requestId: 3 }, [sample('click', { page: 2 }), sample('click', { page: 3 })]],
  ]);
  assert.deepEqual(cancelled, [3]);
  assert.deepEqual(outcomes, [
    [1, 'failed'],
    [2, 'failed'],
    [4, 'cancelled'],
    [5, 'failed'],
  ]);
});

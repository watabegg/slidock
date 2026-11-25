import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ForwardReceiver, ForwardSender, slidePoint } from '../src/input-forward.ts';

const scope = { deckId: 'deck', page: 1, clickIndex: 0, blackout: false };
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

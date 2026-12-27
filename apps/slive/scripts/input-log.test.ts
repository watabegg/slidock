import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InputLog } from '../src/input-log.ts';

const sample = (kind, page = 1) => ({
  kind,
  u: 0.5,
  v: 0.5,
  w: 960,
  h: 540,
  button: -1,
  buttons: 0,
  mods: 0,
  page,
  clickIndex: page - 1,
});

test('log tracks meaningful input in page order for the full document', () => {
  const log = new InputLog();
  log.document('first', true);
  assert.equal(log.complete, true);
  log.record(sample('move'), false);
  log.record(sample('leave'), false);
  assert.equal(log.dirty, false);
  log.record(sample('wheel'), true);
  log.record(sample('down'), true);
  log.record(sample('move'), false);
  log.interrupt();
  log.interrupt();
  log.record(sample('move'), false);
  log.record(sample('click', 2), false);
  log.record(sample('down', 2), false);
  log.record(sample('up', 2), false);
  log.document('first', true);
  assert.equal(log.dirty, true);
  assert.deepEqual(log.snapshot(), [
    sample('wheel'),
    sample('down'),
    sample('move'),
    sample('cancel'),
    sample('click', 2),
    sample('down', 2),
    sample('up', 2),
  ]);
  log.document('second', false);
  assert.deepEqual(log.snapshot(), []);
  assert.equal(log.complete, false);
  assert.equal(log.dirty, false);
  log.document('second', true);
  log.record(sample('click'), true);
  assert.equal(log.complete, false, 'enabling mid-document cannot complete the log');
  log.document('third', true);
  assert.equal(log.complete, true);
  log.clear();
  log.document('third', true);
  assert.equal(
    log.complete,
    false,
    'disabling and re-enabling leaves the same document incomplete',
  );
});

test('one sample over the cap discards history and warns only once per document', (context) => {
  const warn = context.mock.method(console, 'warn', () => {});
  const log = new InputLog();
  log.document('first', true);
  const click = sample('click');
  for (let i = 0; i < 20_000; i++) log.record(click, true);
  assert.equal(log.snapshot().length, 20_000);
  assert.equal(log.overflow, false);
  assert.equal(log.record(click, false), 'overflowed');
  assert.equal(log.record(click, false), 'ignored');
  assert.equal(log.overflow, true);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepEqual(log.snapshot(), []);
  log.document('second', true);
  assert.equal(log.overflow, false);
});

test('an acknowledgement clears only the snapshot version for the current document', () => {
  const log = new InputLog();
  log.document('first', true);
  log.record(sample('click'), false);
  const first = log.snapshotVersion();
  log.record(sample('click'), false);
  log.confirm(first);
  assert.equal(log.dirty, true);
  const second = log.snapshotVersion();
  log.confirm(second);
  assert.equal(log.dirty, false);
  assert.equal(log.snapshot().length, 2);

  log.document('second', true);
  log.record(sample('click'), false);
  log.confirm(second);
  assert.equal(log.dirty, true);
  log.confirm(log.snapshotVersion());
  assert.equal(log.dirty, false);
});

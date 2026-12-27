import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const compiled = await build({
  stdin: {
    contents:
      'export * from "./note-drafts"; export * from "./leave-guard"; export * from "./deck-switch"; export * from "./slideshow";',
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
  },
  bundle: true,
  format: 'esm',
  write: false,
});
const { LeaveGuard, NoteDrafts, nextPreview, acceptsSwitch, initialSlideshow, slideshowActions } =
  await import(
    'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
  );

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const readView = (deckId, page) => ({
  deckId,
  page,
  text: `Saved ${page}`,
  revision: 'R1',
  sourceChanged: false,
});
const port = (options = {}) => ({
  read: async (id, page) => readView(id, page),
  save: async () => 'R2',
  error: (cause) => cause,
  changed() {},
  ...options,
});

async function edit(notes, id, page, text) {
  await notes.show(id, page);
  notes.edit();
  notes.input(text);
}

test('late note reads cannot replace the active draft or a later read of the same page', async () => {
  const old = deferred();
  let count = 0;
  const drafts = new NoteDrafts(
    port({
      read: (id, page) => (++count === 1 ? old.promise : Promise.resolve(readView(id, page))),
    }),
    'markdown',
    true,
  );
  const first = drafts.show('deck', 1);
  await edit(drafts, 'deck', 2, 'page two draft');
  await edit(drafts, 'deck', 1, 'new page one draft');
  old.resolve({ ...readView('deck', 1), text: 'old value' });
  await first;
  assert.equal(drafts.state.text, 'new page one draft');
  assert.deepEqual(drafts.summaries('deck', 1), [{ page: 2, status: 'dirty' }]);
  await drafts.show('deck', 2);
  assert.equal(drafts.state.kind, 'read');
  assert.equal(drafts.state.text, 'page two draft');
});

for (const mode of ['markdown', 'sidecar']) {
  test(`${mode}: batches save in order and apply the source revision at the correct scope`, async () => {
    const first = deferred();
    const requests = [];
    const notes = new NoteDrafts(
      port({
        save: (args) => {
          requests.push(args);
          return args.page === 1 ? first.promise : Promise.resolve('R3');
        },
      }),
      mode,
      true,
    );
    await edit(notes, 'deck', 2, 'two');
    await edit(notes, 'deck', 1, 'one');
    const saving = notes.savePages('deck', [2, 1]);
    assert.deepEqual(
      requests.map(({ page }) => page),
      [1],
    );
    notes.input('new input while saving');
    first.resolve('R2');
    assert.equal(await saving, null);
    assert.deepEqual(
      requests.map(({ page, expectedRevision }) => [page, expectedRevision]),
      [
        [1, 'R1'],
        [2, mode === 'markdown' ? 'R2' : 'R1'],
      ],
    );
    assert.equal(notes.state.text, 'new input while saving');
    assert.equal(notes.state.dirty, true);
    assert.equal(notes.snapshot()['deck:1'].view.revision, mode === 'markdown' ? 'R3' : 'R2');
  });
}

test('U4 skip is enabled after save failure and the remaining drafts survive leaving', async () => {
  const requests = [];
  const notes = new NoteDrafts(
    port({
      save: async ({ page }) => {
        requests.push(page);
        if (page === 2) throw { code: 'note_conflict' };
        return 'R2';
      },
    }),
    'markdown',
    true,
  );
  await edit(notes, 'deck', 3, 'three');
  await edit(notes, 'deck', 2, 'two');
  await edit(notes, 'deck', 1, 'one');
  let left = 0;
  const guard = new LeaveGuard({
    pages: (id) => notes.summaries(id).map(({ page }) => page),
    deckIds: () => notes.deckIds(),
    save: (id, pages) => notes.savePages(id, pages),
    visible: () => true,
    changed() {},
  });
  const leaving = guard.request('library', 'deck', async () => {
    left++;
  });
  await guard.skip();
  assert.equal(left, 0);
  assert.equal(guard.state.slideshowContinues, true);
  await Promise.all([guard.confirm(), guard.confirm()]);
  assert.deepEqual(requests, [1, 2]);
  assert.equal(guard.state.failedPage, 2);
  assert.deepEqual(guard.state.pages, [2, 3]);
  assert.equal(notes.snapshot()['deck:2'].text, 'two');
  await guard.skip();
  await leaving;
  assert.equal(left, 1);
  assert.equal(guard.state, null);
  assert.equal(notes.snapshot()['deck:3'].text, 'three');
  const closing = guard.request('close', 'another-deck', async () => {
    left++;
  });
  assert.deepEqual(guard.state.pages, [2, 3]);
  assert.equal(guard.state.slideshowContinues, false);
  await guard.confirm();
  await guard.skip();
  await closing;
  assert.equal(left, 2);
  for (const intent of ['switch-deck', 'connect']) {
    const request = guard.request(intent, 'deck', async () => {
      left++;
    });
    await guard.confirm();
    assert.equal(guard.state.failedPage, 2);
    await guard.skip();
    assert.equal(left, 2);
    assert.equal(guard.state.intent, intent);
    guard.cancel();
    await request;
  }
});

test('next preview follows the core click-first bounds and ends at the last click', () => {
  const totals = [0, 2, 1];
  assert.deepEqual(nextPreview({ page: 2, clickIndex: 1 }, totals), {
    kind: 'click',
    page: 2,
    clickIndex: 2,
    clickTotal: 2,
    status: 'loading',
  });
  assert.deepEqual(nextPreview({ page: 2, clickIndex: 2 }, totals), {
    kind: 'page',
    page: 3,
    clickIndex: 0,
    clickTotal: 1,
    status: 'loading',
  });
  assert.deepEqual(nextPreview({ page: 3, clickIndex: 1 }, totals), { kind: 'end' });
});

test('stale switch replies and unsupported slideshow actions are ignored', () => {
  const pending = { kind: 'pending', requestId: 3 };
  const idle = { kind: 'idle', requestId: 3 };
  assert.equal(acceptsSwitch(idle, pending), false);
  assert.equal(acceptsSwitch(pending, idle), true);
  assert.equal(acceptsSwitch(pending, { kind: 'idle', requestId: 2 }), false);
  assert.deepEqual(slideshowActions(initialSlideshow, false, false, 2), {
    blackout: false,
    startSlideshow: false,
    swapSlideshow: false,
    endSlideshow: false,
  });
  const visible = { ...initialSlideshow, phase: 'unconfirmed', actual: { visible: true } };
  assert.deepEqual(slideshowActions(visible, true, true, 2), {
    blackout: false,
    startSlideshow: false,
    swapSlideshow: false,
    endSlideshow: true,
  });
  assert.equal(slideshowActions(visible, true, false, 1).swapSlideshow, false);
  assert.equal(slideshowActions(visible, true, false, 2).swapSlideshow, true);
});

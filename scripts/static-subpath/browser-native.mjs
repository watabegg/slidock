import assert from 'node:assert/strict';

// Exercise the actual Slive controller and the packed site's bridge on different origins.
export async function assertNativePlayback(page, parentOrigin, origin, native, requests) {
  const deck = native.decks.find(({ id }) => id === 'topic/deep');
  assert.ok(deck);
  await page.goto(parentOrigin + '/native.html');
  await page.addScriptTag({ url: parentOrigin + '/frame-controller.js' });
  const state = {
    deckId: deck.id,
    revision: deck.revision,
    page: 1,
    clickIndex: 0,
    sessionRevision: 1,
  };
  await page.evaluate(
    ({ origin, native, state }) => {
      const reports = [],
        outcomes = [],
        errors = [],
        messages = [];
      const controller = new window.NativeFrameController(document.querySelector('iframe'), {
        origin,
        basePath: native.basePath,
        decks: native.decks,
        onRendered: (report) => reports.push(report),
        onResyncOutcome: (outcome) => outcomes.push(outcome.result),
        onError: (error) => errors.push(error),
      });
      // Slive starts loading an audience frame only once its window is actually shown.
      controller.setAudienceVisible(true);
      window.playback = { controller, reports, outcomes, errors, messages };
      addEventListener('message', (event) => {
        if (event.origin === origin) messages.push(event.data);
        controller.message(event);
      });
      controller.update(state);
    },
    { origin, native, state },
  );

  async function render() {
    await page.waitForFunction(
      (revision) =>
        window.playback.errors.length ||
        window.playback.reports.some((report) => report.sessionRevision === revision),
      state.sessionRevision,
      { timeout: 20_000 },
    );
    const { latest, errors } = await page.evaluate(() => ({
      latest: window.playback.reports.at(-1),
      errors: window.playback.errors,
    }));
    assert.deepEqual(errors, []);
    assert.equal(latest.deckId, deck.id);
    assert.equal(latest.page, state.page);
    assert.equal(latest.clickIndex, state.clickIndex);
    const url = new URL(latest.url);
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, `${native.basePath}${deck.id}/${state.page}/`);
    assert.deepEqual(url.searchParams.getAll('clicks'), [String(state.clickIndex)]);
    for (const key of ['nativeMount', 'nativeProtocol', 'nativeParentOrigin'])
      assert.equal(url.searchParams.has(key), false, `ACK still contains ${key}`);
    assert.equal(latest.clickElements.length, 2);
    const iframe = await page.locator('iframe:not(.native-standby)').elementHandle();
    const playbackFrame = await iframe.contentFrame();
    assert.ok(playbackFrame);
    // Slidev can still be transitioning click opacity when the bridge reports its route.
    await playbackFrame.waitForFunction(
      ({ page, clickIndex }) => {
        const targets = [
          ...document.querySelectorAll(
            `#slide-content .slidev-page[data-slidev-no="${page}"] .slidev-vclick-target`,
          ),
        ];
        return (
          targets.length === 2 &&
          targets.filter((element) => {
            const style = getComputedStyle(element);
            return style.visibility !== 'hidden' && Number(style.opacity) > 0;
          }).length === clickIndex
        );
      },
      { page: state.page, clickIndex: state.clickIndex },
    );
    return latest;
  }

  const first = await render();
  const ready = await page.evaluate(
    () => window.playback.messages.find((message) => message.nativeBridgeReady)?.nativeBridgeReady,
  );
  const readyUrl = new URL(ready.url);
  assert.equal(readyUrl.pathname, `${native.basePath}${deck.id}/1/`);
  assert.equal(readyUrl.searchParams.get('nativeParentOrigin'), parentOrigin);
  assert.equal(readyUrl.searchParams.get('nativeMount'), ready.mount);
  const requestOffset = requests.findIndex(({ url }) => url.includes('nativeMount='));
  assert.notEqual(requestOffset, -1);

  let report = first;
  for (const [pageNo, clickIndex] of [
    [1, 1],
    [1, 2],
    [2, 0],
    [2, 1],
    [2, 2],
  ]) {
    Object.assign(state, { page: pageNo, clickIndex, sessionRevision: state.sessionRevision + 1 });
    await page.evaluate((next) => window.playback.controller.update(next), state);
    report = await render();
    assert.equal(report.documentToken, first.documentToken, 'navigation replaced the iframe');
  }
  assert.equal(await page.evaluate(() => window.playback.controller.resyncSupported()), true);

  // Delay the real replay to check that ACKs from the retired token cannot promote the standby frame.
  await page.evaluate(
    ({ state, token }) => {
      const playback = window.playback;
      const controller = playback.controller;
      playback.send = controller.postPointer.bind(controller);
      controller.postPointer = (slot, data) => {
        if (data.nativePointerReplayLog) playback.held = { slot, data };
        else playback.send(slot, data);
      };
      const samples = [0, 1, 2].map((clickIndex) => ({
        kind: 'move',
        u: 0.4,
        v: 0.4,
        w: 960,
        h: 540,
        button: -1,
        buttons: 0,
        mods: 0,
        page: state.page,
        clickIndex,
      }));
      controller.resync(
        { requestId: 1, documentToken: token, deckId: state.deckId, revision: state.revision },
        samples,
      );
    },
    { state, token: first.documentToken },
  );
  await page.waitForFunction(
    () => window.playback.held || window.playback.errors.length || window.playback.outcomes.length,
  );
  const held = await page.evaluate(() => ({
    errors: window.playback.errors,
    outcomes: window.playback.outcomes,
    id: window.playback.held?.data.nativePointerReplayLog.id,
    url: window.playback.held?.slot.frame.src,
  }));
  assert.deepEqual(held.errors, []);
  assert.deepEqual(held.outcomes, []);
  assert.equal(new URL(held.url).pathname, `${native.basePath}${deck.id}/2/`);
  const spare = page.frame({ url: held.url });
  assert.ok(spare);
  await spare.evaluate(
    ({ id, token, report, parentOrigin }) => {
      parent.postMessage({ nativePointerReplayed: id, documentToken: token }, parentOrigin);
      parent.postMessage({ nativeRendered: report }, parentOrigin);
    },
    { id: held.id, token: first.documentToken, report, parentOrigin },
  );
  await page.waitForFunction(
    (token) =>
      window.playback.messages.some(
        (message) => message.nativePointerReplayed && message.documentToken === token,
      ),
    first.documentToken,
  );
  assert.deepEqual(await page.evaluate(() => window.playback.outcomes), []);
  assert.equal(
    await page.evaluate(() => window.playback.controller.documentToken()),
    first.documentToken,
  );
  await page.evaluate(() => {
    const { send, held } = window.playback;
    send(held.slot, held.data);
  });
  await page.waitForFunction(() => window.playback.outcomes.includes('completed'));
  const synced = await page.evaluate(() => ({
    token: window.playback.controller.documentToken(),
    report: window.playback.reports.at(-1),
    outcomes: window.playback.outcomes,
    messages: window.playback.messages,
  }));
  assert.notEqual(synced.token, first.documentToken);
  assert.deepEqual(synced.outcomes, ['promoted', 'completed']);
  assert.equal(synced.report.clickIndex, 2);
  assert.ok(
    synced.messages.some(
      (message) =>
        message.nativePointerReplayed === held.id && message.documentToken === synced.token,
    ),
  );
  const documents = requests.slice(requestOffset).filter(({ url }) => url.includes('nativeMount='));
  assert.equal(documents.length, 2);
  assert.ok(documents.every(({ url, status }) => /\/\d+\/\?/.test(url) && status === 200));
  return { ready, initialToken: first.documentToken, synced, documents };
}

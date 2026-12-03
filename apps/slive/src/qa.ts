import { postQaCommand } from './qa-command';

type NativeQaElementMap = {
  notes: HTMLTextAreaElement;
  'note-status': HTMLSpanElement;
  save: HTMLButtonElement;
  deck: HTMLIFrameElement;
  'next-preview': HTMLIFrameElement;
};

(async () => {
  const element = <Id extends keyof NativeQaElementMap>(id: Id): NativeQaElementMap[Id] =>
    document.getElementById(id) as NativeQaElementMap[Id];
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => window.setTimeout(resolve, ms));
  const until = async (fn: () => unknown): Promise<void> => {
    for (let i = 0; i < 100; i++) {
      if (fn()) return;
      await sleep(100);
    }
    throw new Error('condition timeout');
  };
  const button = (action: string) =>
    document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
  const noteKind = () => document.getElementById('notes-panel')?.dataset.kind;
  async function editNote(): Promise<HTMLTextAreaElement> {
    await until(() => noteKind() === 'read');
    check('reading mode keeps the editor hidden', element('notes').hidden);
    button('note-edit').click();
    await until(() => noteKind() === 'editing' && !element('notes').hidden);
    return element('notes');
  }
  async function saveNote(): Promise<void> {
    button('note-save').click();
    await until(
      () => noteKind() === 'read' && Object.keys(window.__nativePoc!.getDrafts()).length === 0,
    );
  }
  const assertions: Array<{ name: string; pass: boolean }> = [];
  const check = (name: string, condition: unknown): void => {
    assertions.push({ name, pass: !!condition });
    if (!condition) throw new Error(name);
  };
  let qaCommands = 0;
  const report = (data: Record<string, unknown>): Promise<void> =>
    window.__nativePoc!.invoke('viewer_ready', { report: { qa: { ...data, qaCommands } } });
  try {
    await until(() => window.__nativePoc);
    const poc = window.__nativePoc!;
    // The native host injects this script only with NATIVE_POC_QA enabled.
    const qaCommand = (command: Record<string, unknown>, id: 'deck' | 'next-preview' = 'deck') => {
      const token = poc.getFrameDocumentToken(id);
      if (!token) throw new Error('QA target has no bridge document token');
      const origin = poc.getOrigin();
      postQaCommand(element(id), token, origin.startsWith('http') ? origin : '*', command);
      qaCommands++;
    };
    const snapshot = await poc.invoke('snapshot');
    check('presenter starts at library', document.body.classList.contains('library-open'));
    await until(() => document.querySelector('.deck-card'));
    if (snapshot.decks.some((deck) => deck.id === 'aaa/aaa1')) {
      await until(() => document.querySelector('.deck-cover img'));
      const cover = document.querySelector<HTMLImageElement>('.deck-cover img')!;
      await until(() => cover.complete && cover.naturalWidth > 0);
      check(
        'library loads thumbnails and frontmatter',
        document.querySelector('.deck-card h3')!.textContent!.includes('AAA 1'),
      );
      check(
        'library groups decks by category',
        [...document.querySelectorAll('.library-category > h2')]
          .map((heading) => heading.textContent?.replace(/\s+/g, ''))
          .join(',') === 'aaa2,bbb2',
      );
      check(
        'library shows the title bar and search',
        getComputedStyle(document.getElementById('titlebar')!).display !== 'none' &&
          !!document.querySelector('#titlebar #library-search'),
      );
      await sleep(16000);
      check(
        'idle library does not start hidden slide loads',
        poc.frames.stats.documentLoads === 0 && !document.getElementById('status')!.textContent,
      );
      check(
        'title bar brand aligns with the library sidebar',
        Math.abs(
          document.querySelector('#titlebar .titlebar-brand')!.getBoundingClientRect().width -
            document.querySelector('.library-sidebar')!.getBoundingClientRect().width,
        ) < 1,
      );
      const categoryButtons = [
        ...document.querySelectorAll<HTMLButtonElement>('#library-categories button'),
      ];
      categoryButtons.find((button) => button.textContent?.trim().startsWith('bbb'))!.click();
      check(
        'sidebar selects a category',
        document.querySelectorAll('.deck-card').length === 2 &&
          document.querySelector('.library-category > h2')!.textContent?.replace(/\s+/g, '') ===
            'bbb2',
      );
      document.querySelector<HTMLButtonElement>('#library-categories button')!.click();
      check(
        'sidebar restores all categories',
        document.querySelectorAll('.deck-card').length === 4,
      );
      await poc.invoke('capture', { label: 'presenter', name: 'library' });
      const search = document.getElementById('library-search') as HTMLInputElement;
      search.value = 'bbb';
      search.dispatchEvent(new Event('input'));
      check('library search filters decks', document.querySelectorAll('.deck-card').length === 2);
      search.value = '';
      search.dispatchEvent(new Event('input'));
    }
    if (!snapshot.sourceOrigin && !snapshot.decks.some((deck) => deck.id === 'probe')) {
      const beforeSettings = await poc.invoke('settings_get');
      document.querySelector<HTMLButtonElement>('#titlebar [data-open-settings]')!.click();
      const settingsDialog = document.getElementById('settings-dialog') as HTMLDialogElement;
      await until(() => settingsDialog.open);
      document.querySelector<HTMLButtonElement>('[data-theme-choice=dark]')!.click();
      await until(() => document.documentElement.dataset.theme === 'dark');
      check('dark appearance persists', (await poc.invoke('settings_get')).theme === 'dark');
      await poc.invoke('capture', { label: 'presenter', name: 'settings-dark' });
      document.querySelector<HTMLButtonElement>('[data-theme-choice=light]')!.click();
      await until(() => document.documentElement.dataset.theme === 'light');
      await poc.invoke('capture', { label: 'presenter', name: 'settings-light' });
      document.getElementById('settings-close')!.click();
      let rejected = false;
      try {
        await poc.invoke('settings_connect', {
          connection: 'web',
          url: 'https://example.com/slides/?invalid=1',
        });
      } catch {
        rejected = true;
      }
      check(
        'invalid connection retains current settings',
        rejected && (await poc.invoke('settings_get')).connection === beforeSettings.connection,
      );
      const siteUrl = snapshot.viewerOrigin + snapshot.viewerBasePath;
      await poc.invoke('settings_connect', { connection: 'web', url: siteUrl });
      const connected = await poc.invoke('settings_get');
      check(
        'Slidock connection is validated and saved',
        connected.connection === 'web' && connected.url === siteUrl,
      );
      await poc.invoke('settings_connect', { connection: 'local', url: '' });
      check(
        'local connection can be restored',
        (await poc.invoke('settings_get')).connection === 'local',
      );
      await poc.invoke('settings_theme', { theme: beforeSettings.theme });
    }
    document.querySelector<HTMLButtonElement>('.deck-card')!.click();
    await until(() => !document.body.classList.contains('library-open'));
    check('card opens presenter without deck select', !document.getElementById('decks'));
    const selectedDeck = poc.getState().deckId;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true }));
    await until(() => document.body.classList.contains('library-open'));
    check('back shortcut returns to library', document.body.classList.contains('library-open'));
    check(
      'back restores selected card focus',
      (document.activeElement as HTMLElement)?.dataset.deckId === selectedDeck,
    );
    (document.activeElement as HTMLButtonElement).click();
    await until(() => !document.body.classList.contains('library-open'));

    const rendered = async (): Promise<NativeRenderedReport> => {
      const state = poc.getState();
      const deck = snapshot.decks.find((item) => item.id === state.deckId);
      const playback = deck?.playback;
      let result: NativeRenderedReport | undefined;
      await until(() => {
        result = [...poc.rendered.values()].find(
          (current) =>
            current.deckId === state.deckId &&
            current.page === state.page &&
            current.clickIndex === state.clickIndex &&
            current.loaded &&
            current.sessionRevision === state.sessionRevision &&
            (playback?.kind !== 'revision-query' ||
              (deck !== undefined &&
                new URL(current.url).searchParams.getAll(playback.parameter).length === 1 &&
                new URL(current.url).searchParams.get(playback.parameter) === deck.revision)),
        );
        return result !== undefined;
      });
      return result!;
    };

    if (snapshot.decks.some((deck) => deck.id === 'probe')) {
      let audienceRevision = -1;
      let audienceToken: string | undefined;
      const audienceTokens = new Set<string>();
      const unlisten = await window.__TAURI__.event.listen(
        'qa-audience-rendered',
        ({ payload }) => {
          audienceTokens.add(payload.documentToken);
          if (payload.sessionRevision < audienceRevision) return;
          audienceRevision = payload.sessionRevision;
          audienceToken = payload.documentToken;
        },
      );
      const audienceRendered = () =>
        until(() => audienceRevision === poc.getState().sessionRevision);
      await rendered();
      check('bridge supports pointer forwarding', poc.frames.pointerSupported());
      check('bridge supports resync', poc.frames.resyncSupported());
      type ProbePointer = Omit<NativePointerSample, 'w' | 'h'>;
      const sample = (
        kind: ProbePointer['kind'],
        fields: Partial<ProbePointer> = {},
      ): ProbePointer => {
        const { page, clickIndex } = poc.getState();
        return {
          kind,
          page,
          clickIndex,
          u: 0.4,
          v: 0.5,
          button: ['down', 'up', 'click'].includes(kind) ? 0 : -1,
          buttons: kind === 'down' || kind === 'move' ? 1 : 0,
          mods: 0,
          ...fields,
        };
      };
      const pointer = (event: ProbePointer) => qaCommand({ nativeTestPointer: [event] });
      const wheel = () => pointer(sample('wheel', { dy: -120, deltaMode: 0 }));
      const drag = async () => {
        pointer(sample('down'));
        for (let step = 1; step <= 8; step++) {
          await sleep(50);
          pointer(sample('move', { u: 0.4 + step * 0.01, v: 0.5 + step * 0.002 }));
        }
        pointer(sample('up', { u: 0.48, v: 0.516 }));
      };
      const phase = async (name: string, operation: () => void | Promise<void>) => {
        await report({ forwardPhase: name });
        await operation();
        await sleep(350);
      };
      const click = () => pointer(sample('click', { u: 0.48, v: 0.48 }));
      const changePage = async (direction: 'next' | 'previous') => {
        await poc.action(direction);
        await rendered();
        await audienceRendered();
      };
      const resume = async (expectReload: boolean, immediateClick = false) => {
        const token = audienceToken;
        const loads = audienceTokens.size;
        poc.toggleForwarding();
        if (immediateClick) click();
        if (expectReload) await until(() => audienceToken !== token);
        await sleep(350);
        check(
          expectReload
            ? 'resync replaces the audience document once'
            : 'resume keeps the audience document',
          audienceTokens.size === loads + Number(expectReload) &&
            (audienceToken !== token) === expectReload,
        );
      };
      const missedClicks = async () => {
        poc.toggleForwarding();
        // Capture remains enabled via the input log even though the live sender is disabled.
        await sleep(100);
        click();
        click();
        await sleep(150);
      };
      const resyncEnabled = poc.resyncEnabled();
      check(
        'host reads the saved resync preference at startup',
        (await poc.invoke('settings_get')).resyncOnResume === resyncEnabled,
      );
      if (resyncEnabled) {
        let completedRequest = 0;
        const unlistenResync = await window.__TAURI__.event.listen(
          'pointer-resync-result',
          ({ payload }) => {
            if (payload.result === 'completed') completedRequest = payload.requestId;
          },
        );
        await poc.invoke('slideshow_apply', { displayIndex: null, fullscreen: false });
        await until(() => poc.forwarding());
        await audienceRendered();
        await changePage('next');
        await phase('resync-seed-button', click);
        await changePage('previous');
        await phase('resync-off-camera', async () => {
          poc.toggleForwarding();
          await drag();
          wheel();
        });
        await phase('resync-camera', () => resume(true));
        await phase('resync-other-page', async () => {
          await changePage('next');
          await until(() => completedRequest > 0);
        });
        await phase('resync-other-page-live', click);
        await phase('resync-off-button', missedClicks);
        await phase('resync-button', () => resume(true, true));
        await phase('resync-dirty-resume', async () => {
          const previous = completedRequest;
          poc.toggleForwarding();
          await resume(true);
          await changePage('previous');
          await until(() => completedRequest > previous);
          await changePage('next');
        });
        await phase('resync-no-input', async () => {
          poc.toggleForwarding();
          await resume(false);
        });
        await poc.action('toggleBlackout');
        await audienceRendered();
        await phase('resync-blackout-off', missedClicks);
        await phase('resync-blackout', () => resume(true, true));
        await poc.invoke('capture', { label: 'audience', name: 'resync-blackout', focus: false });
        await poc.action('toggleBlackout');
        await audienceRendered();
        await poc.invoke('capture', { label: 'audience', name: 'resync-resumed', focus: false });
        unlistenResync();
      } else {
        await phase('hidden', async () => {
          check('capture stays disabled with slideshow hidden', !poc.forwarding());
          const input = {
            ...sample('wheel', { dy: -120 }),
            w: 1,
            h: 1,
            deckId: 'probe',
            epoch: Date.now(),
            seq: 1,
          };
          check(
            'Rust rejects forwarding while hidden',
            !(await poc.invoke('pointer_forward', { input })),
          );
          pointer(sample('move', { buttons: 0 }));
        });
        await poc.invoke('slideshow_apply', { displayIndex: null, fullscreen: false });
        await until(() => poc.forwarding());
        await audienceRendered();
        await phase('drag', drag);
        await phase('wheel', wheel);
        await poc.invoke('capture', { label: 'audience', name: 'forward-dot', focus: false });
        await phase('off', async () => {
          const toggle = button('toggleForwarding');
          if (toggle) toggle.click();
          else poc.toggleForwarding();
          await until(() => !poc.forwarding());
          check('toggle OFF stops capture', !poc.forwarding());
          wheel();
        });
        await phase('on', () => {
          poc.toggleForwarding();
          check('toggle ON restarts capture', poc.forwarding());
          wheel();
        });
        await phase('blackout', async () => {
          await poc.action('toggleBlackout');
          check(
            'capture stays active during blackout',
            poc.getState().blackout && poc.forwarding(),
          );
          await drag();
        });
        await poc.action('toggleBlackout');
        await phase('page-reset', async () => {
          pointer(sample('down'));
          await sleep(250);
          await poc.action('next');
          await rendered();
          await audienceRendered();
          check('changed to button slide', poc.getState().page === 2);
        });
        await phase('click', click);
        await phase('no-resync-off-button', missedClicks);
        await phase('no-resync-button', () => resume(false, true));
      }
      await poc.invoke('slideshow_end');
      await until(() => !poc.forwarding());
      await poc.setResync(!resyncEnabled);
      check(
        'resync preference is saved and applied',
        (await poc.invoke('settings_get')).resyncOnResume === !resyncEnabled &&
          poc.resyncEnabled() === !resyncEnabled,
      );
      await poc.setResync(resyncEnabled);
      unlisten();
      await report({ complete: true, assertions, resyncEnabled });
      return;
    }

    if (snapshot.notesMode === 'sidecar') {
      const initialRender = await rendered();
      await until(() => noteKind() === 'read');
      check('remote local notes enabled', snapshot.notesAvailable && noteKind() === 'read');
      const deckId = poc.getState().deckId;
      const page = poc.getState().page;
      const deck = snapshot.decks.find((item) => item.id === deckId);
      if (!deck) throw new Error('selected deck is missing from native snapshot');
      const revisionPlayback = deck.playback?.kind === 'revision-query' ? deck.playback : undefined;
      const revisionPinned = revisionPlayback !== undefined;
      const prior = await poc.invoke('read_notes', { deckId, page });
      const marker = revisionPinned ? 'STEP7_SIDECARE_NOTE_日本語' : 'REMOTE_LOCAL_NOTE_POC_日本語';
      const persistedFromPreviousRun = prior.text === marker;
      const revisionWarning = prior.sourceChanged;
      const revisionA = deck.revision;
      if (revisionPlayback) {
        const initialUrl = new URL(initialRender.url);
        const expectedContent = revisionWarning ? 'STEP7_REVISION_B' : 'STEP7_REVISION_A';
        check(
          'connected page is pinned to its manifest revision',
          initialUrl.searchParams.getAll(revisionPlayback.parameter).length === 1 &&
            initialUrl.searchParams.get(revisionPlayback.parameter) === revisionA,
        );
        check(
          'connected page displays its published revision content',
          initialRender.text.includes(expectedContent),
        );
        if (revisionWarning) {
          check(
            'reconnected config uses the newer Worker revision',
            initialUrl.searchParams.get(revisionPlayback.parameter) === revisionA,
          );
          check('notes from the previous connection remain available', persistedFromPreviousRun);
        }
        await poc.invoke('capture', {
          label: 'presenter',
          name: revisionWarning ? 'step7-b-connected-given' : 'step7-a-connected-given',
        });
      }
      if (revisionWarning)
        check(
          'updated source warning visible',
          element('note-status').textContent!.includes('更新'),
        );
      if (revisionPinned) {
        if (!persistedFromPreviousRun) {
          check('initial notes have no stale-source warning', !revisionWarning);
          await editNote();
          element('notes').value = marker;
          element('notes').dispatchEvent(new Event('input'));
          await saveNote();
          await poc.invoke('capture', { label: 'presenter', name: 'step7-note-saved' });
          await poc.invoke('capture', { label: 'presenter', name: 'revision-a-before-b' });
          await poc.invoke('capture', { label: 'audience', name: 'revision-a-before-b' });
        }
      } else {
        await editNote();
        element('notes').value = marker;
        element('notes').dispatchEvent(new Event('input'));
        await saveNote();
      }
      const reopened = await poc.invoke('qa_reopen_notes', { deckId, page });
      if (revisionPinned) {
        check(
          'remote note is visible after reopening its sidecar store',
          reopened.text === marker && reopened.sourceChanged === revisionWarning,
        );
        if (revisionWarning)
          await poc.invoke('capture', { label: 'presenter', name: 'step7-note-reopened' });
      } else {
        check(
          'remote note saved and reopened',
          reopened.text === marker && !reopened.sourceChanged,
        );
      }
      let conflicted = false;
      try {
        await poc.invoke('save_notes', {
          deckId,
          page,
          expectedRevision: revisionPinned ? (prior.revision === '0' ? '-1' : '0') : prior.revision,
          text: 'stale overwrite',
        });
      } catch {
        conflicted = true;
      }
      check('remote note rejects stale write', conflicted);
      let invalid = false;
      try {
        await poc.invoke('read_notes', { deckId, page: 0 });
      } catch {
        invalid = true;
      }
      check('remote note rejects invalid page', invalid);
      let pinning: Record<string, unknown> | undefined;
      if (revisionPinned && !revisionWarning) {
        const source = element('deck').src;
        const initialSession = poc.getState();
        const initialLoads = poc.frames.stats.documentLoads;
        const controlUrl = await poc.invoke('qa_control_url');
        const publishResponse = await fetch(`${controlUrl}/publish-b`, { method: 'POST' });
        if (!publishResponse.ok)
          throw new Error(`Worker B publish handshake returned HTTP ${publishResponse.status}`);
        const publication = (await publishResponse.json()) as {
          id?: string;
          revision?: string;
          entry?: string;
        };
        const revisionB = publication.revision;
        check(
          'Worker accepted a new publication for the same deck',
          publication.id === deckId &&
            typeof revisionB === 'string' &&
            revisionB !== revisionA &&
            typeof publication.entry === 'string' &&
            new URL(publication.entry).origin === snapshot.viewerOrigin &&
            new URL(publication.entry).pathname === `/${deckId}/1` &&
            new URL(publication.entry).searchParams.getAll('revision').length === 1 &&
            new URL(publication.entry).searchParams.get('revision') === revisionB,
        );
        const stateDuringPublish = poc.getState();
        check(
          'active Stage session remains on revision A after publishing B',
          stateDuringPublish.deckId === deckId &&
            stateDuringPublish.revision === revisionA &&
            stateDuringPublish.page === initialSession.page &&
            stateDuringPublish.sessionRevision === initialSession.sessionRevision &&
            element('deck').src === source &&
            new URL(source).searchParams.get('revision') === revisionA,
        );
        await poc.invoke('capture', { label: 'presenter', name: 'step7-b-published' });

        await poc.action('next');
        await until(() => poc.getState().page === initialSession.page + 1);
        const nextPage = await rendered();
        await poc.action('previous');
        await until(() => poc.getState().page === initialSession.page);
        const afterPublish = await rendered();
        const afterUrl = new URL(afterPublish.url);
        check(
          'persistent frame re-renders revision A content after B is current',
          afterPublish.sessionRevision > initialRender.sessionRevision &&
            afterUrl.searchParams.getAll('revision').length === 1 &&
            afterUrl.searchParams.get('revision') === revisionA &&
            afterPublish.text.includes('STEP7_REVISION_A') &&
            !afterPublish.text.includes('STEP7_REVISION_B') &&
            nextPage.documentToken === initialRender.documentToken &&
            afterPublish.documentToken === initialRender.documentToken &&
            poc.frames.stats.documentLoads === initialLoads,
        );
        await poc.invoke('capture', { label: 'presenter', name: 'revision-a-after-b' });
        await poc.invoke('capture', { label: 'presenter', name: 'step7-a-still-pinned' });
        await poc.invoke('capture', { label: 'audience', name: 'revision-a-after-b' });
        pinning = {
          revisionA,
          revisionB,
          initialUrl: initialRender.url,
          currentIframeSrc: source,
          reRenderedUrl: afterPublish.url,
          reRenderedText: afterPublish.text,
          documentToken: afterPublish.documentToken,
          documentLoads: poc.frames.stats.documentLoads,
        };
      } else if (revisionPinned) {
        await poc.invoke('capture', { label: 'presenter', name: 'step7-b-reconnected' });
        await poc.invoke('capture', { label: 'presenter', name: 'revision-b-reconnect' });
        await poc.invoke('capture', { label: 'audience', name: 'revision-b-reconnect' });
        pinning = {
          revisionB: revisionA,
          initialUrl: initialRender.url,
          content: initialRender.text,
          persistedFromPreviousRun,
          revisionWarning,
        };
      }
      if (revisionPinned && revisionWarning)
        await poc.invoke('capture', { label: 'presenter', name: 'step7-warning-visible' });
      const remote: Array<Record<string, unknown>> = [];
      for (const deck of snapshot.decks) {
        await poc.action('selectDeck', deck.id);
        await until(() => poc.getState().deckId === deck.id && poc.getState().page === 1);
        const before = await rendered();
        const revision = poc.getState().sessionRevision;
        qaCommand({ nativeTestKey: 'Enter', nativeTestKeyUp: 'Enter' });
        await until(() => poc.getState().sessionRevision === revision + 1);
        const after = await rendered();
        await sleep(200);
        check(`${deck.id} remote shortcut once`, poc.getState().sessionRevision === revision + 1);
        check(
          `${deck.id} remote persistent document`,
          before.documentToken === after.documentToken,
        );
        const pageWithClicks = deck.clickTotals.findIndex((total) => total > 0) + 1;
        if (pageWithClicks > 0) {
          while (poc.getState().page < pageWithClicks) {
            await poc.action('next');
            await rendered();
          }
          const click = poc.getState().clickIndex;
          const clickDocument = (await rendered()).documentToken;
          await poc.action('next');
          const clicked = await rendered();
          check(
            `${deck.id} remote click remains in its document`,
            poc.getState().clickIndex === click + 1 &&
              clicked.documentToken === clickDocument &&
              (deck.playback?.kind !== 'revision-query' ||
                (new URL(clicked.url).searchParams.getAll(deck.playback.parameter).length === 1 &&
                  new URL(clicked.url).searchParams.get(deck.playback.parameter) ===
                    deck.revision)),
          );
        }
        check(
          `${deck.id} remote bounded frames`,
          document.querySelectorAll('#viewer>iframe').length <= 2,
        );
        remote.push({
          deckId: deck.id,
          documentToken: after.documentToken,
          runtimeVersion: after.runtimeVersion,
          theme: after.theme,
        });
      }
      await poc.invoke('capture', { label: 'audience', name: 'remote-audience' });
      await report({
        complete: true,
        assertions,
        remote,
        revisionPinning: pinning,
        viewerOrigin: snapshot.viewerOrigin,
        sourceOrigin: snapshot.sourceOrigin,
        notes: { persistedFromPreviousRun, revisionWarning },
      });
      return;
    }
    if (!snapshot.decks.some((deck) => deck.id === 'aaa/aaa1')) {
      const profiles: Array<Record<string, unknown>> = [];
      for (const deck of snapshot.decks) {
        await poc.action('selectDeck', deck.id);
        await until(() => poc.getState().deckId === deck.id && poc.getState().page === 1);
        const before = await rendered();
        const revision = poc.getState().sessionRevision;
        const loads = poc.frames.stats.documentLoads;
        qaCommand({ nativeTestKey: 'Enter', nativeTestKeyUp: 'Enter' });
        await until(() => poc.getState().page === 2);
        const after = await rendered();
        await sleep(250);
        check(
          `${deck.id} hostile keydown/keyup one Rust transition`,
          poc.getState().sessionRevision === revision + 1 && poc.getState().clickIndex === 0,
        );
        check(
          `${deck.id} persistent document`,
          before.documentToken === after.documentToken && poc.frames.stats.documentLoads === loads,
        );
        check(
          `${deck.id} runtime version`,
          after.runtimeVersion === (deck.id.startsWith('v52/') ? '52.15.2' : '53.0.0'),
        );
        await poc.invoke('capture', {
          label: 'audience',
          name: `profile-${deck.id.replaceAll('/', '-')}`,
        });
        profiles.push({
          deckId: deck.id,
          runtimeVersion: after.runtimeVersion,
          theme: after.theme,
          documentToken: after.documentToken,
          readyLatencyMs: after.nativeReadyLatencyMs,
        });
      }
      await report({
        complete: true,
        assertions,
        profiles,
        session: poc.getState(),
        flicker: {
          stats: poc.frames.stats,
          activeFrames: document.querySelectorAll('#viewer>iframe').length,
        },
      });
      return;
    }
    await until(() => poc.getState()?.page === 1);
    const initialRender = await rendered();
    const initialDocument = initialRender.documentToken;
    const initialLoads = poc.frames.stats.documentLoads;
    await poc.invoke('capture', { label: 'presenter', name: 'initial' });
    await poc.invoke('capture', { label: 'audience', name: 'initial' });
    const start = poc.getState().sessionRevision;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await until(() => poc.getState().page === 2);
    await sleep(1800);
    check(
      'wrapper Enter one transition',
      poc.getState().sessionRevision === start + 1 && poc.getState().clickIndex === 0,
    );
    qaCommand({ nativeTestKey: 'Enter' });
    await until(() => poc.getState().clickIndex === 1);
    await sleep(1400);
    check(
      'frame Enter one transition with theme shortcut suppressed',
      poc.getState().sessionRevision === start + 2,
    );
    const blocked = poc.getState().sessionRevision;
    qaCommand({ nativeTestKey: 'Enter', repeat: true });
    qaCommand({ nativeTestNavClick: true });
    await sleep(400);
    check(
      'frame repeats and stock controls cannot bypass Rust',
      poc.getState().sessionRevision === blocked,
    );
    qaCommand({ nativeTestSlideClick: true });
    await sleep(300);
    check('slide click does not advance', poc.getState().sessionRevision === blocked);
    const clickOne = await rendered();
    check(
      'actual rendered click-one visibility',
      clickOne.page === 2 &&
        clickOne.clickElements.length === 2 &&
        clickOne.clickElements[0].visible &&
        !clickOne.clickElements[1].visible,
    );
    await poc.invoke('capture', { label: 'presenter', name: 'click-one' });
    await poc.invoke('capture', { label: 'audience', name: 'click-one' });
    await poc.action('next');
    await sleep(1200);
    await poc.action('next');
    await sleep(1200);
    const third = await rendered();
    check(
      'native third slide code and math loaded',
      third.page === 3 && third.loaded && third.text.includes('E'),
    );
    await poc.invoke('capture', { label: 'presenter', name: 'page-three' });
    await report({
      flicker: {
        phase: 'same-deck',
        documentStable: third.documentToken === initialDocument,
        documentLoads: poc.frames.stats.documentLoads,
        initialLoads,
        stats: poc.frames.stats,
      },
    });
    if (
      third.documentToken !== initialDocument ||
      poc.frames.stats.documentLoads !== initialLoads
    ) {
      throw new Error('same deck document reloaded');
    }
    check(
      'click sequence then page advance',
      poc.getState().page === 3 &&
        poc.getState().clickIndex === 0 &&
        poc.getState().sessionRevision === start + 4,
    );
    await poc.action('previous');
    await sleep(1400);
    await rendered();
    check(
      'previous returns previous final click',
      poc.getState().page === 2 && poc.getState().clickIndex === 2,
    );
    const editor = await editNote();
    editor.focus();
    const before = poc.getState().sessionRevision;
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(300);
    check('notes keyboard suppression', poc.getState().sessionRevision === before);
    const original = editor.value;
    const editText = (text: string) => {
      editor.value = text;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const edited = `${original}\nNative PoC save roundtrip.`;
    editText(edited);
    await saveNote();
    const noteLocation = { deckId: poc.getState().deckId, page: poc.getState().page };
    const reopened = await poc.invoke('qa_reopen_notes', noteLocation);
    check('saved private mapping survives new document instance', reopened.text === edited);
    await editNote();
    editText(original);
    await saveNote();
    check(
      'notes restore roundtrip',
      (await poc.invoke('read_notes', noteLocation)).text === original,
    );
    await editNote();
    const draft = `${original}\nPreserved draft.`;
    editText(draft);
    button('next').click();
    await until(() => poc.getState().page === 3);
    check(
      'presenter Next retains draft and shows the save notice on another page',
      Object.values(poc.getDrafts()).some((entry) => entry.text === draft) &&
        !!document.querySelector('#draft-notice [data-action="draft-save"]'),
    );
    button('home').click();
    await until(() => (document.getElementById('leave-dialog') as HTMLDialogElement).open);
    check('leaving prompts for saving', !document.body.classList.contains('library-open'));
    button('leave-cancel').click();
    await poc.action('previous');
    const expectedParagraphs = draft.split(/\n+/).filter((line) => line.trim());
    await until(
      () =>
        JSON.stringify(
          [...document.querySelectorAll('#notes-read > p')].map((line) => line.textContent),
        ) === JSON.stringify(expectedParagraphs),
    );
    await editNote();
    editText(original);
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await editNote();
    editText(draft);
    await poc.invoke('qa_audience_next');
    await until(() => poc.getState().page === 3);
    check(
      'audience input reaches Rust and retains the draft',
      Object.values(poc.getDrafts()).some((entry) => entry.text === draft),
    );
    await poc.action('previous');
    await editNote();
    editText(original);
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('restoring the original clears the draft', Object.keys(poc.getDrafts()).length === 0);
    const beforePreview = poc.getState().sessionRevision;
    await until(() => poc.getFrameDocumentToken('next-preview'));
    qaCommand({ nativeTestKey: 'Enter' }, 'next-preview');
    await sleep(300);
    check('next preview is read only', poc.getState().sessionRevision === beforePreview);
    await poc.action('toggleTimer');
    await sleep(600);
    await poc.action('toggleTimer');
    check(
      'Rust timer pause elapsed',
      poc.getState().timer.startedAt === null && poc.getState().timer.elapsedMs >= 500,
    );
    await poc.action('resetTimer');
    check('Rust timer reset', poc.getState().timer.elapsedMs === 0);
    const monitors = await poc.invoke('displays');
    const displayResult = await poc.invoke('slideshow_apply', {
      displayIndex: monitors.length ? 0 : null,
      fullscreen: true,
    });
    check('slideshow apply returns checking', displayResult.phase === 'checking');
    const untilSlideshow = async (
      predicate: (state: Awaited<ReturnType<typeof slideshowState>>) => boolean,
    ) => {
      for (let i = 0; i < 35; i++) {
        const current = await slideshowState();
        if (predicate(current)) return current;
        await sleep(100);
      }
      throw new Error('slideshow state timeout');
    };
    function slideshowState() {
      return poc.invoke('slideshow_get');
    }
    const actual = await untilSlideshow(
      (current) => current.busy === null && current.actual.visible === true,
    );
    await until(() => document.getElementById('slideshow-chip')?.dataset.phase === actual.phase);
    await poc.action('toggleBlackout');
    await until(() => document.getElementById('viewer')?.dataset.blackout === 'true');
    check(
      'blackout preserves presenter frame',
      poc.getState().blackout &&
        element('deck').isConnected &&
        getComputedStyle(document.getElementById('blackout')!).display === 'none',
    );
    await poc.invoke('capture', { label: 'audience', name: 'blackout' });
    await poc.action('toggleTimer');
    const beforeEnd = poc.getState();
    await poc.invoke('slideshow_end');
    const ended = await untilSlideshow(
      (current) => current.phase === 'hidden' && current.request === null,
    );
    await until(() => !poc.getState().blackout);
    check(
      'ending slideshow clears blackout and preserves page, clicks and timer',
      ended.actual.visible === false &&
        poc.getState().page === beforeEnd.page &&
        poc.getState().clickIndex === beforeEnd.clickIndex &&
        poc.getState().timer.startedAt === beforeEnd.timer.startedAt,
    );
    await poc.invoke('slideshow_apply', { displayIndex: null, fullscreen: false });
    await untilSlideshow((current) => current.busy === null && current.actual.visible === true);
    if (monitors.length > 1) {
      await poc.invoke('slideshow_swap');
      await untilSlideshow((current) => current.busy === null && current.actual.visible === true);
    }
    await report({ assertions, monitors, displayResult, actual, ended });
    await poc.action('selectDeck', 'bbb/bbb1');
    await rendered();
    await sleep(400);
    await poc.invoke('capture', { label: 'audience', name: 'other-deck' });
    check(
      'deck switch resets page/click/blackout',
      poc.getState().deckId === 'bbb/bbb1' &&
        poc.getState().page === 1 &&
        poc.getState().clickIndex === 0 &&
        !poc.getState().blackout,
    );
    await report({
      complete: true,
      assertions,
      session: poc.getState(),
      flicker: {
        sameDeckDocumentStable: true,
        initialDocument,
        initialLoads,
        stats: poc.frames.stats,
        activeFrames: document.querySelectorAll('#viewer>iframe').length,
      },
    });
  } catch (error) {
    await report({
      complete: false,
      error: String(error),
      status: document.getElementById('status')?.textContent,
      frameStats: window.__nativePoc?.frames.stats,
      assertions,
    });
  }
})();

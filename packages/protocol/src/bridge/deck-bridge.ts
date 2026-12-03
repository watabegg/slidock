import { isNativeFrameState, isNativePointerSample } from '../contracts/guards.js';
import { encodeDeckPath, isSlidockStaticEntry } from '../contracts/site.js';
import { POINTER_PROTOCOL_CLICK_AWARE } from '../contracts/wire.js';
import type {
  NativeFrameState,
  NativeNavigationAction,
  NativePointerReplay,
} from '../contracts/wire.js';
import { deckPointer, inSlide } from './pointer.js';
import type { NativeSlidevQueryValue, NativeSlidevRuntime } from './types.js';

const replayTimeoutMs = 5000;
const nativeQueryKeys = [
  'nativeProtocol',
  'nativeParentOrigin',
  'nativeMount',
  'nativePreview',
  'embedded',
];
type ReplayBatch = {
  id: number;
  samples: NativePointerReplay[];
  deadline: number;
  cancelled: boolean;
};

function isNativeMessageRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function pointerReplay(value: unknown): NativePointerReplay | undefined {
  if (isNativePointerSample(value)) return value;
  if (isNativeMessageRecord(value) && value.kind === 'reset') {
    const sample = { ...value, kind: 'cancel' } as const;
    if (isNativePointerSample(sample)) return { ...sample, kind: 'reset' };
  }
}

function isParentOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  // Tauri also uses a custom scheme whose origin the URL API serializes as "null".
  return (
    url.origin === value ||
    (url.protocol === 'tauri:' && !!url.host && value === `tauri://${url.host}`)
  );
}

function staticClicks(value: NativeSlidevQueryValue): number | undefined {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return;
  const clicks = Number(value);
  if (clicks <= 0xffff_ffff) return clicks;
}

(() => {
  if (window.__nativeSlidevBridge) return;
  const params = new URLSearchParams(location.search);
  const parentOrigin = params.get('nativeParentOrigin');
  const staticEntry = window.__slidockStaticEntry;
  if (
    staticEntry !== undefined &&
    (parent === window ||
      params.get('nativeProtocol') !== '1' ||
      !parentOrigin ||
      !isParentOrigin(parentOrigin))
  )
    return;
  if (
    params.get('nativeProtocol') === '1' &&
    (parent === window || !parentOrigin || !params.get('nativeMount'))
  )
    return;
  const documentToken = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const post = (data: Record<string, unknown>): void =>
    parent.postMessage(data, parentOrigin && parentOrigin !== 'null' ? parentOrigin : '*');
  function postFailure(error: unknown): void {
    post({
      nativeFailure: { documentToken, mount: params.get('nativeMount'), message: String(error) },
    });
  }
  if (staticEntry !== undefined && !isSlidockStaticEntry(staticEntry)) {
    postFailure('invalid Slidock static entry');
    return;
  }
  const deckId =
    staticEntry?.deckId ??
    location.pathname
      .replace(/\/\d+\/?$/, '')
      .replace(/^\//, '')
      .split('/')
      .map(decodeURIComponent)
      .join('/');
  const deckBase = staticEntry && `${staticEntry.basePath}${encodeDeckPath(deckId)}/`;
  const initialPath = location.pathname;
  const preview = params.has('nativePreview');
  // Installed before module/theme listeners by the local server or opt-in Web player.
  window.__nativeSlidevBridge = true;

  function staticPage(pathname: string): number | undefined {
    if (!deckBase || !staticEntry || !pathname.startsWith(deckBase)) return;
    const path = pathname.slice(deckBase.length);
    if (!/^[1-9][0-9]*\/$/.test(path)) return;
    const page = Number(path.slice(0, -1));
    if (page <= staticEntry.pageCount) return page;
  }

  const editing = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    !!target.closest('input,textarea,select,[contenteditable=true],[contenteditable=""]');
  const actionFor = (key: string): NativeNavigationAction | null =>
    ['ArrowRight', 'ArrowDown', ' ', 'Enter', 'PageDown'].includes(key)
      ? 'next'
      : ['ArrowLeft', 'ArrowUp', 'Backspace', 'PageUp'].includes(key)
        ? 'previous'
        : ['b', 'B', '.'].includes(key)
          ? 'toggleBlackout'
          : null;
  let batch: ReplayBatch | undefined;
  function postKey(action: NativeNavigationAction | 'escape'): void {
    if (preview || batch) return;
    if (action === 'escape') post({ nativeEscape: true, documentToken });
    else post({ nativeInput: action, documentToken });
  }
  let diagnosticCount = 0;
  for (const method of ['error', 'warn'] as const) {
    const original = console[method].bind(console) as (...args: unknown[]) => void;
    console[method] = (...args: unknown[]) => {
      original(...args);
      if (diagnosticCount++ < 20) {
        post({
          nativeDiagnostic: { console: method, message: args.map(String).join(' ').slice(0, 1200) },
        });
      }
    };
  }
  window.addEventListener(
    'error',
    (event: ErrorEvent) => {
      const target = event.target;
      let source: string | undefined;
      if (target && 'src' in target && typeof target.src === 'string') source = target.src;
      if (!source && target && 'href' in target && typeof target.href === 'string')
        source = target.href;
      post({
        nativeDiagnostic: { error: event.message || 'resource error', source: source || undefined },
      });
    },
    true,
  );
  window.addEventListener('unhandledrejection', (event) => {
    post({ nativeDiagnostic: { rejection: String(event.reason) } });
  });
  const QuietBroadcastChannel = class {
    addEventListener(): void {}
    removeEventListener(): void {}
    postMessage(): void {}
    close(): void {}
  };
  window.BroadcastChannel = QuietBroadcastChannel as unknown as typeof BroadcastChannel;
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && !event.repeat) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.isTrusted) postKey('escape');
        return;
      }
      const kind = actionFor(event.key);
      // Native owns navigation even if a theme binds an extra key. Ordinary text
      // keeps its browser default, while later theme shortcut listeners are quiet.
      event.stopImmediatePropagation();
      if (!kind || editing(event.target)) return;
      event.preventDefault();
      if (event.isTrusted && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat) {
        postKey(kind);
      }
    },
    true,
  );
  window.addEventListener(
    'keyup',
    (event) => {
      event.stopImmediatePropagation();
      if (actionFor(event.key) && !editing(event.target)) event.preventDefault();
    },
    true,
  );
  const pointer = deckPointer((sample) => post({ nativePointer: sample, documentToken }), preview);
  // Slidev also handles pointerdown and swipes; stop these before stock handlers.
  for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchmove', 'touchend']) {
    window.addEventListener(
      type,
      (event) => {
        if (
          !preview &&
          (editing(event.target) ||
            ('pointerType' in event && event.pointerType === 'mouse' && inSlide(event.target)))
        )
          return;
        event.stopImmediatePropagation();
      },
      true,
    );
  }
  if (staticEntry) {
    // Router guards cover SPA transitions. Native anchor activation also has a browser default.
    for (const type of ['click', 'auxclick']) {
      window.addEventListener(
        type,
        (event) => {
          const target = event.target;
          const element =
            target instanceof Element
              ? target
              : target instanceof Node
                ? target.parentElement
                : null;
          const link = element?.closest('a[href]');
          if (!link) return;
          const href = link.getAttribute('href')!;
          const url = URL.canParse(href, location.href) ? new URL(href, location.href) : null;
          const destination = link.getAttribute('target');
          if (
            url?.origin === location.origin &&
            staticPage(url.pathname) !== undefined &&
            (!destination || destination.toLowerCase() === '_self')
          )
            return;
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        true,
      );
    }
  }
  window.addEventListener(
    'click',
    (event) => {
      const eventTarget = event.target;
      const target =
        eventTarget instanceof Element
          ? eventTarget
          : eventTarget instanceof Node
            ? eventTarget.parentElement
            : null;
      if (!target) return;
      if (preview || target.closest('nav')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (editing(target) || target.closest('a,button') || inSlide(target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Pointer clicks do not advance a presentation; navigation uses explicit controls or keys.
    },
    true,
  );
  window.addEventListener(
    'contextmenu',
    (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  let latest: NativeFrameState | undefined;
  let rendered: NativeFrameState | undefined;
  let applying = false;
  let ready = false;
  const frame = (): Promise<void> =>
    new Promise((resolve) => requestAnimationFrame(() => resolve()));
  function queueReplayLog(value: unknown): void {
    if (
      preview ||
      batch ||
      !rendered ||
      !isNativeMessageRecord(value) ||
      typeof value.id !== 'number' ||
      !Number.isSafeInteger(value.id) ||
      value.id < 1 ||
      !Array.isArray(value.samples)
    )
      return;
    const samples: NativePointerReplay[] = [];
    for (const valueSample of value.samples) {
      const sample = pointerReplay(valueSample);
      if (!sample || sample.page !== rendered.page) return;
      samples.push(sample);
    }
    batch = {
      id: value.id,
      samples,
      deadline: performance.now() + replayTimeoutMs,
      cancelled: false,
    };
    pointer.suspendCapture(true);
    void applyLatest();
  }
  const replayCurrent = (replay: ReplayBatch) =>
    batch === replay && !replay.cancelled && performance.now() < replay.deadline;
  async function bounded<Value>(
    promise: Promise<Value>,
    timeoutMessage = 'slide assets did not load within 12 seconds',
  ): Promise<Value> {
    let timer: number | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error(timeoutMessage)), 12000);
        }),
      ]);
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  }
  function runtime(): NativeSlidevRuntime | undefined {
    return window.__slidevLabNative;
  }
  function currentSlide(page: number): HTMLElement | undefined {
    return [...document.querySelectorAll<HTMLElement>('#slide-content .slidev-page')].find(
      (slide) => {
        const style = getComputedStyle(slide);
        return (
          Number(slide.dataset.slidevNo) === page &&
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          Number(style.opacity) !== 0 &&
          slide.getBoundingClientRect().width > 0 &&
          !slide.querySelector('.slidev-slide-loading') &&
          !slide.textContent!.includes('Loading slide...') &&
          !slide.textContent!.includes('Failed to fetch this slide.')
        );
      },
    );
  }
  function replaceSlide(
    router: NativeSlidevRuntime['router'],
    state: Pick<NativeFrameState, 'page' | 'clickIndex'>,
    nativeState = false,
  ): Promise<unknown> {
    if (staticEntry && (state.page > staticEntry.pageCount || state.clickIndex > 0xffff_ffff))
      throw new Error('native state is outside the static playback range');
    const current = router.currentRoute.value;
    const query: Record<string, NativeSlidevQueryValue> = {
      ...current.query,
      clicks: String(state.clickIndex),
    };
    if (nativeState) query.embedded = 'true';
    if (preview) query.nativePreview = 'true';
    const path = `/${state.page}${staticEntry ? '/' : ''}`;
    return router.replace(staticEntry ? { path, query, hash: current.hash } : { path, query });
  }

  function atRoute(
    router: NativeSlidevRuntime['router'],
    state: Pick<NativeFrameState, 'page' | 'clickIndex'>,
  ): boolean {
    const { path, query } = router.currentRoute.value;
    if (staticEntry) {
      const currentClicks = new URLSearchParams(location.search).getAll('clicks');
      return (
        path === `/${state.page}/` &&
        staticPage(location.pathname) === state.page &&
        currentClicks.length === 1 &&
        staticClicks(currentClicks[0]) === state.clickIndex &&
        staticClicks(query.clicks) === state.clickIndex
      );
    }
    return path === `/${state.page}` && Number(query.clicks || 0) === state.clickIndex;
  }

  function clickLayout(slide: HTMLElement) {
    return [slide, ...slide.querySelectorAll<HTMLElement>('.slidev-vclick-target')].map(
      (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const { display, visibility, pointerEvents } = getComputedStyle(element);
        return {
          element,
          layout: [x, y, width, height, display, visibility, pointerEvents].join(),
        };
      },
    );
  }

  async function stableClickDom(
    page: number,
    current: () => boolean,
  ): Promise<HTMLElement | undefined> {
    let previous: ReturnType<typeof clickLayout> | undefined;
    while (current()) {
      // Compare consecutive frames in case a v-click target is still moving
      // after the router commits Vue's update.
      await frame();
      if (!current()) return;
      const slide = currentSlide(page);
      const layout = slide && clickLayout(slide);
      const lastLayout = previous;
      if (
        layout &&
        lastLayout?.length === layout.length &&
        layout.every(
          ({ element, layout }, i) =>
            element === lastLayout[i].element && layout === lastLayout[i].layout,
        )
      )
        return slide;
      previous = layout;
    }
  }

  async function replayLog(replay: ReplayBatch): Promise<boolean> {
    const { router } = runtime()!;
    const { samples } = replay;
    const current = () => replayCurrent(replay);
    for (let start = 0; start < samples.length;) {
      if (!current()) return false;
      const scope = samples[start];
      pointer.scope(scope);
      await replaceSlide(router, scope);
      if (!current()) return false;
      const slide = await stableClickDom(scope.page, current);
      if (!current() || !slide || !atRoute(router, scope)) return false;
      do {
        pointer.replay(samples[start++]);
        await Promise.resolve();
        if (!current()) return false;
      } while (samples[start]?.clickIndex === scope.clickIndex);
    }
    return current();
  }

  async function render(
    state: NativeFrameState,
    restoring: boolean,
  ): Promise<HTMLElement | undefined> {
    const { router, slides } = runtime()!;
    const slideModule = slides[state.page - 1];
    if (!slideModule?.load) throw new Error('native runtime slide loader unavailable');
    const loaded = await bounded(slideModule.load());
    if (state !== latest) return;
    if (!loaded?.default) throw new Error('slide module failed to load');
    if (restoring) pointer.scope(state);
    await replaceSlide(router, state, true);
    if (state !== latest) return;
    const deadline = performance.now() + 12000;
    while (state === latest) {
      if (performance.now() > deadline) break;
      let slide = currentSlide(state.page);
      if (slide) {
        await bounded(
          Promise.all([
            document.fonts?.ready || Promise.resolve(),
            ...[...slide.querySelectorAll<HTMLImageElement>('img')].map((image) =>
              image.decode
                ? image.decode()
                : image.complete
                  ? Promise.resolve()
                  : new Promise<void>((resolve, reject) => {
                      image.addEventListener('load', () => resolve(), { once: true });
                      image.addEventListener('error', reject, { once: true });
                    }),
            ),
          ]),
        );
        if (state !== latest) return;
        if (restoring) {
          slide = await stableClickDom(
            state.page,
            () => state === latest && performance.now() <= deadline,
          );
          if (state !== latest) return;
          if (!slide) break;
        } else {
          await frame();
          if (state !== latest) return;
          await frame();
          if (state !== latest) return;
          // Re-entering a slide can cancel its leave transition and reset opacity
          // to zero after router.replace resolves. Keep waiting through that reset.
          slide = currentSlide(state.page);
        }
        if (slide) {
          if (!atRoute(router, state)) throw new Error('rendered route differs from Rust state');
          return slide;
        }
      }
      await frame();
    }
    if (state === latest) throw new Error('current slide did not become visible');
  }

  function reportRender(state: NativeFrameState, slide: HTMLElement): void {
    const canonical = new URL(location.href);
    for (const key of ['nativeMount', 'nativeProtocol', 'nativeParentOrigin'])
      canonical.searchParams.delete(key);
    post({
      nativeRendered: {
        url: canonical.href,
        deckId,
        page: state.page,
        clickIndex: state.clickIndex,
        sessionRevision: state.sessionRevision,
        documentToken,
        loaded: true,
        runtimeVersion: window.__slidevLab?.runtimeVersion,
        theme: window.__slidevLab?.theme,
        text: slide.textContent!.slice(0, 600),
        clickElements: [...slide.querySelectorAll<HTMLElement>('.slidev-vclick-target')].map(
          (element) => ({
            text: element.textContent,
            visible:
              getComputedStyle(element).visibility !== 'hidden' &&
              getComputedStyle(element).opacity !== '0',
          }),
        ),
      },
    });
    const { slides } = runtime()!;
    for (const index of [state.page - 2, state.page]) {
      slides[index]?.load!().catch((error) =>
        post({ nativeDiagnostic: { prefetch: String(error) } }),
      );
    }
  }

  async function applyLatest(): Promise<void> {
    if (applying || !ready || !latest) return;
    applying = true;
    const replay = batch;
    let replayed = false;
    try {
      if (replay) {
        try {
          replayed = (await replayLog(replay)) && replayCurrent(replay);
        } catch (error) {
          if (replayCurrent(replay)) post({ nativeDiagnostic: { message: String(error) } });
        }
        if (!replayed) pointer.scope();
      }
      while (latest) {
        const state: NativeFrameState = latest;
        try {
          const slide = await render(state, !!replay);
          if (state !== latest || !slide) continue;
          const acknowledge = replay && replayed && replayCurrent(replay);
          if (replay && !acknowledge) pointer.scope();
          pointer.scope(state);
          if (state !== rendered || !replay) reportRender(state, slide);
          rendered = state;
          if (acknowledge) post({ nativePointerReplayed: replay.id, documentToken });
        } catch (error) {
          if (state !== latest) continue;
          pointer.scope();
          rendered = undefined;
          postFailure(error);
        }
        break;
      }
    } finally {
      if (replay) {
        batch = undefined;
        pointer.suspendCapture(false);
      }
      applying = false;
      if (batch) void applyLatest();
    }
  }
  let qaToken: string | undefined;
  const usedQaTokens = new Set<string>();
  function qaMessage(data: Record<string, unknown>): void {
    if (!ready || parent === window) return;
    const arm = data.nativeQaArm;
    if (
      isNativeMessageRecord(arm) &&
      arm.documentToken === documentToken &&
      typeof arm.token === 'string' &&
      arm.token.length >= 16 &&
      arm.token.length <= 128 &&
      !usedQaTokens.has(arm.token)
    ) {
      qaToken = arm.token;
      return;
    }
    if (batch || !qaToken || data.nativeQaToken !== qaToken) return;
    usedQaTokens.add(qaToken);
    qaToken = undefined;
    if (Array.isArray(data.nativeTestPointer)) {
      // The host cannot inspect the cross-origin deck's slide geometry.
      const rect = document.querySelector('#slide-content')?.getBoundingClientRect();
      for (const value of data.nativeTestPointer) {
        if (!rect || !isNativeMessageRecord(value)) continue;
        const sample = pointerReplay({ ...value, w: rect.width, h: rect.height });
        if (sample) pointer.test(sample);
      }
    }
    if (typeof data.nativeTestKey === 'string' && !data.repeat) {
      if (data.nativeTestKey === 'Escape') postKey('escape');
      else {
        const action = actionFor(data.nativeTestKey);
        if (action && !editing(document.activeElement)) postKey(action);
      }
    }
    if (typeof data.nativeTestKeyUp === 'string') {
      window.dispatchEvent(
        new KeyboardEvent('keyup', { key: data.nativeTestKeyUp, bubbles: true }),
      );
    }
    if (data.nativeTestSlideClick) {
      document
        .querySelector('.slidev-page')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
    if (data.nativeTestNavClick) {
      document
        .querySelector('#app nav button')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
  }
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (
      !event.isTrusted ||
      event.source !== parent ||
      (parentOrigin && event.origin !== parentOrigin) ||
      !isNativeMessageRecord(event.data)
    )
      return;
    const data = event.data;
    const state = data.nativeState;
    if (
      isNativeFrameState(state) &&
      state.deckId === deckId &&
      (!latest || state.sessionRevision > latest.sessionRevision)
    ) {
      if (
        !batch &&
        (!latest || latest.page !== state.page || latest.clickIndex !== state.clickIndex)
      )
        pointer.scope();
      latest = { ...state };
      void applyLatest();
    }
    if (typeof data.nativePointerCapture === 'boolean') pointer.enable(data.nativePointerCapture);
    if (batch && data.nativePointerReplayCancel === batch.id) batch.cancelled = true;
    if (data.nativePointerReplayLog) queueReplayLog(data.nativePointerReplayLog);
    const replay = pointerReplay(data.nativePointerReplay);
    if (replay && !batch) pointer.replay(replay);
    qaMessage(data);
  });
  async function start(): Promise<void> {
    const style = document.createElement('style');
    // WebKit can rasterize fading layers before their ancestor transform scale
    // is applied. Layout zoom gives those layers their final drawing scale.
    style.textContent = `
      #app nav { display: none !important; }
      @supports (zoom: 1) {
        #slide-container {
          display: flex;
          align-items: center;
          justify-content: center;
        }
        #slide-content {
          position: relative;
          left: auto;
          top: auto;
          transform: none;
          zoom: var(--slidev-slide-scale);
          flex: none;
        }
      }
    `;
    document.head.append(style);
    const deadline = performance.now() + 12000;
    try {
      while (!runtime()?.router || !runtime()?.slides) {
        if (performance.now() > deadline) throw new Error('native runtime hook unavailable');
        await frame();
      }
      // The hook is installed before Vue Router has read the initial URL query.
      await bounded(runtime()!.router.isReady(), 'native runtime router did not become ready');
      if (staticEntry) {
        const page = staticPage(initialPath);
        const clicks = params.getAll('clicks');
        const clickIndex = staticClicks(clicks[0]);
        const current = new URLSearchParams(location.search);
        if (
          page === undefined ||
          clicks.length !== 1 ||
          clickIndex === undefined ||
          nativeQueryKeys.some(
            (key) =>
              params.getAll(key).length > 1 ||
              current.getAll(key).length > 1 ||
              params.get(key) !== current.get(key),
          ) ||
          !atRoute(runtime()!.router, { page, clickIndex })
        )
          throw new Error('invalid initial static playback route or query');
      }
    } catch (error) {
      postFailure(error);
      return;
    }
    ready = true;
    post({
      nativeBridgeReady: {
        protocolVersion: 1,
        pointerProtocol: POINTER_PROTOCOL_CLICK_AWARE,
        trustedInput: true,
        deckId,
        documentToken,
        mount: params.get('nativeMount'),
        ...(staticEntry ? { url: location.href } : {}),
      },
    });
    void applyLatest();
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();

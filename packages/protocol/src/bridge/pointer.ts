import { isNativePointerSample } from '../contracts/guards.js';
import type { NativePointerReplay, NativePointerSample } from '../contracts/wire.js';

type Scope = Pick<NativePointerSample, 'page' | 'clickIndex'>;
type Held = {
  target: Element;
  button: number;
  x: number;
  y: number;
  u: number;
  v: number;
  delta: boolean;
  mouse: boolean;
  last: PointerEventInit;
};

export function inSlide(target: EventTarget | null): target is Element {
  return target instanceof Element && !!target.closest('#slide-content') && !target.closest('nav');
}

export function deckPointer(post: (sample: NativePointerSample) => void, preview: boolean) {
  let scope: Scope | undefined;
  let enabled = false;
  let replaying = false;
  let suspended = false;
  let dragging = false;
  let inside = false;
  let held: Held | undefined;
  let scheduled = false;
  const pending: NativePointerSample[] = [];
  const rect = () => document.querySelector('#slide-content')?.getBoundingClientRect();
  const modifiers = (event: MouseEvent) =>
    Number(event.shiftKey) |
    (Number(event.ctrlKey) << 1) |
    (Number(event.altKey) << 2) |
    (Number(event.metaKey) << 3);
  const within = ({ u, v }: NativePointerSample) => u >= 0 && u <= 1 && v >= 0 && v <= 1;

  function flush(): void {
    for (const sample of pending.splice(0)) post(sample);
  }

  function send(sample: NativePointerSample): void {
    if (!isNativePointerSample(sample)) return;
    if (sample.kind !== 'move' && sample.kind !== 'wheel') {
      flush();
      post(sample);
      return;
    }
    if (sample.kind === 'move') {
      const previous = pending.findIndex(({ kind }) => kind === 'move');
      if (previous !== -1) pending.splice(previous, 1);
    }
    const last = pending.at(-1);
    if (
      sample.kind === 'wheel' &&
      last?.kind === 'wheel' &&
      last.mods === sample.mods &&
      last.deltaMode === sample.deltaMode
    ) {
      const combined = {
        ...sample,
        dx: (last.dx ?? 0) + (sample.dx ?? 0),
        dy: (last.dy ?? 0) + (sample.dy ?? 0),
        dz: (last.dz ?? 0) + (sample.dz ?? 0),
      };
      if (isNativePointerSample(combined)) {
        pending.pop();
        sample = combined;
      }
    }
    pending.push(sample);
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        flush();
      });
    }
  }

  function capture(kind: NativePointerSample['kind'], event?: MouseEvent): void {
    if (preview || !enabled || replaying || suspended || !scope) return;
    if (event && !event.isTrusted) return;
    if (event && 'pointerType' in event && event.pointerType !== 'mouse') return;
    const r = rect();
    if (!r?.width || !r.height) return;
    const sample: NativePointerSample = {
      ...scope,
      kind,
      u: event ? Math.max(-4, Math.min(5, (event.clientX - r.left) / r.width)) : 0,
      v: event ? Math.max(-4, Math.min(5, (event.clientY - r.top) / r.height)) : 0,
      w: r.width,
      h: r.height,
      button: event?.button ?? -1,
      buttons: event?.buttons ?? 0,
      mods: event ? modifiers(event) : 0,
    };
    switch (kind) {
      case 'down':
        if (!event || !inSlide(event.target) || dragging) return;
        dragging = true;
        inside = true;
        break;
      case 'move':
        if (dragging && sample.buttons === 0) {
          sample.kind = 'cancel';
          dragging = false;
        } else if (!dragging && !within(sample)) {
          if (!inside) return;
          sample.kind = 'leave';
        }
        inside = within(sample);
        break;
      case 'up':
        if (!dragging) return;
        dragging = false;
        inside = within(sample);
        break;
      case 'cancel':
        if (!dragging) return;
        dragging = false;
        inside = false;
        break;
      case 'leave':
        if (dragging || !inside) return;
        inside = false;
        break;
      case 'click':
        if (!event || event.button !== 0 || !inSlide(event.target)) return;
        break;
      case 'wheel':
        if (!within(sample) || !(event instanceof WheelEvent)) return;
        sample.deltaMode = event.deltaMode as NativePointerSample['deltaMode'];
        sample.dx = event.deltaX;
        sample.dy = event.deltaY;
        sample.dz = event.deltaZ;
        break;
    }
    send(sample);
  }

  for (const [type, kind] of [
    ['pointerdown', 'down'],
    ['pointermove', 'move'],
    ['pointerup', 'up'],
    ['pointercancel', 'cancel'],
    ['wheel', 'wheel'],
    ['click', 'click'],
  ] as const) {
    window.addEventListener(type, (event) => capture(kind, event), true);
  }
  window.addEventListener(
    'pointerout',
    (event) => {
      if (event.relatedTarget === null) capture('leave', event);
    },
    true,
  );
  window.addEventListener('blur', (event) => {
    if (event.isTrusted) capture(dragging ? 'cancel' : 'leave');
  });

  function pointerEvent(kind: string, init: PointerEventInit): PointerEvent {
    return new PointerEvent('pointer' + kind, {
      ...init,
      pointerType: 'mouse',
      pointerId: 1,
      isPrimary: true,
    });
  }

  function cancel(): void {
    if (!held) return;
    const { target, last, button, mouse } = held;
    held = undefined;
    target.dispatchEvent(pointerEvent('cancel', { ...last, button: -1, buttons: 0 }));
    if (mouse) target.dispatchEvent(new MouseEvent('mouseup', { ...last, button, buttons: 0 }));
  }

  function inScope(sample: NativePointerReplay): boolean {
    return !preview && sample.page === scope?.page && sample.clickIndex === scope.clickIndex;
  }

  function dispatch(sample: NativePointerReplay, test = false): void {
    if (!inScope(sample)) return;
    if (sample.kind === 'reset' || sample.kind === 'cancel') {
      cancel();
      return;
    }
    if (sample.kind === 'leave') return;
    const r = rect();
    if (!r?.width || !r.height) return;
    const x = r.left + sample.u * r.width;
    const y = r.top + sample.v * r.height;
    const active = sample.kind === 'move' || sample.kind === 'up' ? held : undefined;
    if (sample.kind === 'up' && !active) return;
    const target = active?.target ?? document.elementFromPoint(x, y);
    if (!target || (!active && !inSlide(target))) return;
    const init: PointerEventInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: active?.delta ? active.x + (sample.u - active.u) * sample.w : x,
      clientY: active?.delta ? active.y + (sample.v - active.v) * sample.h : y,
      button: sample.button,
      buttons: sample.buttons,
      shiftKey: !!(sample.mods & 1),
      ctrlKey: !!(sample.mods & 2),
      altKey: !!(sample.mods & 4),
      metaKey: !!(sample.mods & 8),
    };
    switch (sample.kind) {
      case 'click':
        if (test || !target.closest('a[href]')) {
          target.dispatchEvent(new MouseEvent('click', { ...init, button: 0, detail: 1 }));
        }
        break;
      case 'wheel':
        target.dispatchEvent(
          new WheelEvent('wheel', {
            ...init,
            deltaX: sample.dx,
            deltaY: sample.dy,
            deltaZ: sample.dz,
            deltaMode: sample.deltaMode,
          }),
        );
        break;
      case 'down': {
        cancel();
        const drag: Held = {
          target,
          button: sample.button,
          x,
          y,
          u: sample.u,
          v: sample.v,
          last: init,
          delta: !test && target instanceof HTMLCanvasElement,
          mouse: false,
        };
        held = drag;
        drag.mouse = target.dispatchEvent(pointerEvent('down', init));
        if (drag.mouse) target.dispatchEvent(new MouseEvent('mousedown', init));
        break;
      }
      case 'move':
      case 'up':
        if (active) active.last = init;
        if (sample.kind === 'up') held = undefined;
        target.dispatchEvent(pointerEvent(sample.kind, init));
        if (!active || active.mouse)
          target.dispatchEvent(new MouseEvent('mouse' + sample.kind, init));
        break;
    }
  }

  function withoutCapture(run: () => void): void {
    replaying = true;
    try {
      run();
    } finally {
      replaying = false;
    }
  }

  return {
    enable(next: boolean): void {
      enabled = next && !preview;
      if (!enabled) {
        pending.length = 0;
        dragging = inside = false;
      }
    },
    scope(next?: Scope): void {
      if (next?.page !== scope?.page || next?.clickIndex !== scope?.clickIndex) {
        pending.length = 0;
        dragging = inside = false;
        withoutCapture(cancel);
      }
      scope = next && { page: next.page, clickIndex: next.clickIndex };
    },
    suspendCapture(next: boolean): void {
      suspended = next;
      if (suspended) {
        pending.length = 0;
        dragging = inside = false;
      }
    },
    replay(sample: NativePointerReplay): void {
      withoutCapture(() => dispatch(sample));
    },
    test(sample: NativePointerReplay): void {
      if (!inScope(sample)) return;
      withoutCapture(() => dispatch(sample, true));
      if (enabled && isNativePointerSample(sample)) post(sample);
    },
  };
}

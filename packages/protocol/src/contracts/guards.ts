import type {
  NativeBridgeDiagnostic,
  NativeBridgeFailure,
  NativeBridgeReady,
  NativeClickElement,
  NativeFrameState,
  NativeNavigationAction,
  NativePointerSample,
  NativeRenderedReport,
} from './wire.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isNativeNavigationAction(value: unknown): value is NativeNavigationAction {
  return value === 'next' || value === 'previous' || value === 'toggleBlackout';
}

const pointerKinds = new Set(['move', 'down', 'up', 'cancel', 'click', 'wheel', 'leave']);
const wheelFields = ['dx', 'dy', 'dz', 'deltaMode'];
const pointerFields = new Set([
  'kind',
  'u',
  'v',
  'w',
  'h',
  'button',
  'buttons',
  'mods',
  'page',
  'clickIndex',
  ...wheelFields,
]);

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && value >= min && value <= max;
}

export function isNativePointerSample(value: unknown): value is NativePointerSample {
  return (
    isRecord(value) &&
    Object.keys(value).every((field) => pointerFields.has(field)) &&
    typeof value.kind === 'string' &&
    pointerKinds.has(value.kind) &&
    inRange(value.u, -4, 5) &&
    inRange(value.v, -4, 5) &&
    inRange(value.w, 0, 16384) &&
    value.w > 0 &&
    inRange(value.h, 0, 16384) &&
    value.h > 0 &&
    inRange(value.button, -1, 4) &&
    Number.isInteger(value.button) &&
    inRange(value.buttons, 0, 31) &&
    Number.isInteger(value.buttons) &&
    inRange(value.mods, 0, 15) &&
    Number.isInteger(value.mods) &&
    isPositiveSafeInteger(value.page) &&
    isNonNegativeSafeInteger(value.clickIndex) &&
    wheelFields.every((field) => {
      if (!Object.hasOwn(value, field)) return true;
      if (value.kind !== 'wheel') return false;
      const delta = value[field];
      return field === 'deltaMode'
        ? delta === 0 || delta === 1 || delta === 2
        : inRange(delta, -100000, 100000);
    })
  );
}

export function isNativeFrameState(value: unknown): value is NativeFrameState {
  return (
    isRecord(value) &&
    typeof value.deckId === 'string' &&
    isPositiveSafeInteger(value.page) &&
    isNonNegativeSafeInteger(value.clickIndex) &&
    isNonNegativeSafeInteger(value.sessionRevision)
  );
}

export function isNativeBridgeReady(value: unknown): value is NativeBridgeReady {
  return (
    isRecord(value) &&
    isPositiveSafeInteger(value.protocolVersion) &&
    (value.pointerProtocol === undefined ||
      (typeof value.pointerProtocol === 'number' &&
        Number.isInteger(value.pointerProtocol) &&
        value.pointerProtocol >= 0)) &&
    (!Object.hasOwn(value, 'trustedInput') || typeof value.trustedInput === 'boolean') &&
    typeof value.deckId === 'string' &&
    typeof value.documentToken === 'string' &&
    (typeof value.mount === 'string' || value.mount === null) &&
    (!Object.hasOwn(value, 'url') || typeof value.url === 'string')
  );
}

export function parseNativeBridgeReady(value: unknown): NativeBridgeReady | undefined {
  if (isNativeBridgeReady(value)) return value;
  if (!isRecord(value)) return undefined;
  const { pointerProtocol: _pointerProtocol, ...ready } = value;
  return isNativeBridgeReady(ready) ? ready : undefined;
}

export function isNativeBridgeFailure(value: unknown): value is NativeBridgeFailure {
  return (
    isRecord(value) &&
    typeof value.documentToken === 'string' &&
    (typeof value.mount === 'string' || value.mount === null) &&
    typeof value.message === 'string'
  );
}

export function isNativeBridgeDiagnostic(value: unknown): value is NativeBridgeDiagnostic {
  if (!isRecord(value)) return false;
  if (
    'console' in value &&
    value.console !== undefined &&
    value.console !== 'error' &&
    value.console !== 'warn'
  )
    return false;
  for (const field of ['message', 'error', 'source', 'rejection', 'prefetch'])
    if (field in value && value[field] !== undefined && typeof value[field] !== 'string')
      return false;
  return true;
}

export function isNativeClickElement(value: unknown): value is NativeClickElement {
  return (
    isRecord(value) &&
    (typeof value.text === 'string' || value.text === null) &&
    typeof value.visible === 'boolean'
  );
}

export function isNativeRenderedReport(value: unknown): value is NativeRenderedReport {
  return (
    isRecord(value) &&
    typeof value.url === 'string' &&
    typeof value.deckId === 'string' &&
    isPositiveSafeInteger(value.page) &&
    isNonNegativeSafeInteger(value.clickIndex) &&
    isNonNegativeSafeInteger(value.sessionRevision) &&
    typeof value.documentToken === 'string' &&
    typeof value.loaded === 'boolean' &&
    (!('runtimeVersion' in value) ||
      value.runtimeVersion === undefined ||
      typeof value.runtimeVersion === 'string') &&
    (!('theme' in value) || value.theme === undefined || typeof value.theme === 'string') &&
    typeof value.text === 'string' &&
    Array.isArray(value.clickElements) &&
    value.clickElements.every(isNativeClickElement) &&
    (!('nativeReadyLatencyMs' in value) ||
      value.nativeReadyLatencyMs === undefined ||
      (typeof value.nativeReadyLatencyMs === 'number' &&
        Number.isFinite(value.nativeReadyLatencyMs) &&
        value.nativeReadyLatencyMs >= 0))
  );
}

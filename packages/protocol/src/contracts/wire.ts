export type NativeNavigationAction = 'next' | 'previous' | 'toggleBlackout';

export const POINTER_PROTOCOL_CLICK_AWARE = 3;

export function resyncCapable(pointerProtocol?: number): boolean {
  return (pointerProtocol ?? 0) >= POINTER_PROTOCOL_CLICK_AWARE;
}

export type NativePointerKind = 'move' | 'down' | 'up' | 'cancel' | 'click' | 'wheel' | 'leave';

export interface NativePointerSample {
  kind: NativePointerKind;
  u: number;
  v: number;
  w: number;
  h: number;
  button: number;
  buttons: number;
  mods: number;
  dx?: number;
  dy?: number;
  dz?: number;
  deltaMode?: 0 | 1 | 2;
  page: number;
  clickIndex: number;
}

export type NativePointerReplay =
  | NativePointerSample
  | (Omit<NativePointerSample, 'kind'> & { kind: 'reset' });

export interface NativeFrameState {
  deckId: string;
  page: number;
  clickIndex: number;
  sessionRevision: number;
}

export interface NativeBridgeReady {
  protocolVersion: number;
  pointerProtocol?: number;
  trustedInput?: boolean;
  deckId: string;
  documentToken: string;
  mount: string | null;
  url?: string;
}

export interface NativeBridgeFailure {
  documentToken: string;
  mount: string | null;
  message: string;
}

export interface NativeBridgeDiagnostic {
  console?: 'error' | 'warn';
  message?: string;
  error?: string;
  source?: string;
  rejection?: string;
  prefetch?: string;
}

export interface NativeClickElement {
  text: string | null;
  visible: boolean;
}

export interface NativeRenderedReport {
  url: string;
  deckId: string;
  page: number;
  clickIndex: number;
  sessionRevision: number;
  documentToken: string;
  loaded: boolean;
  runtimeVersion?: string;
  theme?: string;
  text: string;
  clickElements: NativeClickElement[];
  nativeReadyLatencyMs?: number;
}

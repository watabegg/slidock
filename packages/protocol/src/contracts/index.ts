export type {
  Catalog,
  CatalogCategory,
  CatalogDeck,
  JsonValue,
  PublicFrontmatter,
} from './catalog.js';
export { validateCatalog } from './catalog.js';
export type {
  NativeDeck,
  NativeDeckPlayback,
  NativeDeckRouting,
  NativeDeckV3,
  PlayerDocument,
  PlayerDocumentV1,
  PlayerDocumentV2,
  PlayerDocumentV3,
  ValidatedNativeDeck,
  ValidatedPlayerDocument,
} from './player.js';
export { validatePlayerDocument } from './player.js';
export type { RemoteSiteUrl, SlidockStaticEntry } from './site.js';
export {
  encodeDeckPath,
  isCanonicalBasePath,
  isResourcePathWithinBase,
  isSlidockStaticEntry,
  normalizeBasePath,
  parseRemoteSiteUrl,
} from './site.js';
export {
  isNativeBridgeDiagnostic,
  isNativeBridgeFailure,
  isNativeBridgeReady,
  isNativeClickElement,
  isNativeFrameState,
  isNativeNavigationAction,
  isNativePointerSample,
  isNativeRenderedReport,
  parseNativeBridgeReady,
} from './guards.js';
export { POINTER_PROTOCOL_CLICK_AWARE, resyncCapable } from './wire.js';
export type {
  NativeBridgeDiagnostic,
  NativeBridgeFailure,
  NativeBridgeReady,
  NativeClickElement,
  NativeFrameState,
  NativeNavigationAction,
  NativePointerKind,
  NativePointerReplay,
  NativePointerSample,
  NativeRenderedReport,
} from './wire.js';
export * from './jobs.js';

export type { NativeTheme, NativePreferences } from './preferences.js';

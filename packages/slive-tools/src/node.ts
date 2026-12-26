export {
  assertStaticPagesExist,
  canonicalEntryForId,
  inspectDeckSource,
  loadSlidevParser,
  readManifestIfPresent,
  resolveManifestSources,
  validateManifest,
} from './prepare-core.js';
export { fetchPlayerDocument, normalizeOrigin, validatePlayerDocument } from './connect-core.js';
export { readAuthHeadersFile } from './auth-headers.js';

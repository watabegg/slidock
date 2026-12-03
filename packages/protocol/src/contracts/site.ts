export interface RemoteSiteUrl {
  origin: string;
  basePath: string;
  siteUrl: string;
}

export interface SlidockStaticEntry {
  version: 1;
  basePath: string;
  deckId: string;
  pageCount: number;
  features: {
    presenter: boolean;
    print: boolean;
    browserExporter: boolean;
  };
}

export function normalizeBasePath(value = '/'): string {
  if (typeof value !== 'string' || !value.startsWith('/'))
    throw new Error('basePath must be an absolute URL pathname such as /slides/');
  if (value === '/') return '/';
  const segments = value.slice(1).replace(/\/$/, '').split('/');
  if (
    segments.some(
      (segment) =>
        !segment || segment === '.' || segment === '..' || /[^A-Za-z0-9._~-]/.test(segment),
    )
  )
    throw new Error('basePath must contain URL-safe path segments without traversal');
  return `/${segments.join('/')}/`;
}

export function isCanonicalBasePath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return normalizeBasePath(value) === value;
  } catch {
    return false;
  }
}

export function encodeDeckPath(id: string): string {
  return id.split('/').map(encodeURIComponent).join('/');
}

export function parseRemoteSiteUrl(input: unknown): RemoteSiteUrl {
  if (typeof input !== 'string' || /[^\x21-\x7e]|[\\%@?#]/.test(input))
    throw new Error('site URL contains invalid raw characters');
  const parts = /^(https?):\/\/([^/]+)(\/.*)?$/i.exec(input);
  if (!parts) throw new Error('site URL must be an absolute HTTP or HTTPS URL');
  const [, scheme, authority, pathname = '/'] = parts;
  const host = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[0-9]+)?$/i.exec(authority)?.[1].toLowerCase();
  if (!host) throw new Error('site URL must have a valid host and optional port');
  if (scheme.toLowerCase() === 'http' && !['localhost', '127.0.0.1', '[::1]'].includes(host))
    throw new Error('site URL requires HTTPS except for localhost, 127.0.0.1, or [::1]');

  // WHATWG URL parsing can remove dot segments and rewrite numeric host aliases.
  const basePath = normalizeBasePath(pathname);
  const url = new URL(input);
  if (!host.startsWith('[') && url.hostname !== host)
    throw new Error('site URL must use a canonical host spelling');
  return { origin: url.origin, basePath, siteUrl: url.origin + basePath };
}

/** Validate a raw resource pathname before parsing or resolving its URL. */
export function isResourcePathWithinBase(pathname: string, basePath: string): boolean {
  if (
    !isCanonicalBasePath(basePath) ||
    !pathname.startsWith(basePath) ||
    /[^\x21-\x7e]|[\\?#]|%(?:2f|5c)/i.test(pathname) ||
    pathname.includes('//')
  )
    return false;
  try {
    const decoded = decodeURIComponent(pathname);
    return (
      decoded.startsWith(basePath) &&
      // oxlint-disable-next-line no-control-regex -- Reject decoded control characters in request paths.
      !/[%\\\u0000-\u001f\u007f]/.test(decoded) &&
      !decoded.split('/').some((segment) => segment === '.' || segment === '..')
    );
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSlidockStaticEntry(value: unknown): value is SlidockStaticEntry {
  return (
    isRecord(value) &&
    Object.keys(value).length === 5 &&
    value.version === 1 &&
    isCanonicalBasePath(value.basePath) &&
    typeof value.deckId === 'string' &&
    !/[\uD800-\uDFFF]/u.test(value.deckId) &&
    value.deckId.split('/').every((segment) => segment && segment !== '.' && segment !== '..') &&
    typeof value.pageCount === 'number' &&
    Number.isSafeInteger(value.pageCount) &&
    value.pageCount >= 1 &&
    isRecord(value.features) &&
    Object.keys(value.features).length === 3 &&
    typeof value.features.presenter === 'boolean' &&
    typeof value.features.print === 'boolean' &&
    typeof value.features.browserExporter === 'boolean'
  );
}

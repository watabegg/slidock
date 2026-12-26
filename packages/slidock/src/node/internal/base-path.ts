export { normalizeBasePath } from '@slidock/protocol/contracts';

export function withBasePath(basePath: string, path = '') {
  return `${basePath}${path.replace(/^\//, '')}`;
}

/** Return a site-local pathname, or null when the request is outside this mount. */
export function stripBasePath(pathname: string, basePath: string) {
  if (basePath === '/') return pathname.startsWith('/') ? pathname : null;
  if (!pathname.startsWith(basePath)) return null;
  return `/${pathname.slice(basePath.length)}`;
}

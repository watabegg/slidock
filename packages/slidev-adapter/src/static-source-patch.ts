import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { SlidockStaticEntry } from '@slidock/protocol/contracts';
import { normalizeModulePath } from './paths.js';

export function staticEntryFeatures(
  defines: Record<string, string>,
): SlidockStaticEntry['features'] {
  return {
    presenter: defines.__SLIDEV_FEATURE_PRESENTER__ === 'true',
    print: defines.__SLIDEV_FEATURE_PRINT__ === 'true',
    browserExporter: defines.__SLIDEV_FEATURE_BROWSER_EXPORTER__ === 'true',
  };
}

export function checkStaticRouteSetup(roots: string[], deckId: string): void {
  for (const root of roots) {
    for (const extension of ['ts', 'js', 'mts', 'mjs']) {
      const name = `setup/routes.${extension}`;
      if (statSync(join(root, name), { throwIfNoEntry: false })?.isFile()) {
        throw new Error(
          `Deck "${deckId}" uses Slidev ${name}. Static playback requires stock Slidev routes. Remove the routes setup or use nativePlayback: 'legacy' at '/'.`,
        );
      }
    }
  }
}

const slidePathSignature =
  'return exporting ? `/export/${no}` : presenter ? `/presenter/${no}` : `/${no}`';
const querySignature = /(\s*)query: \{(\s*)\.\.\.router.currentRoute.value.query/g;

export function patchStaticSources(code: string, id: string, clientRoot: string, version: string) {
  clientRoot = normalizeModulePath(clientRoot).replace(/\/$/, '');
  id = normalizeModulePath(id);
  if (!id.startsWith(clientRoot + '/')) return;
  if (version !== '52.15.2' && version !== '53.0.0')
    throw new Error(`Unsupported Slidev version for static routing: ${version}`);

  const file = id.slice(clientRoot.length + 1);
  const slidePathFile = version === '52.15.2' ? 'logic/slides.ts' : 'logic/slidePath.ts';
  if (file === slidePathFile) {
    if (code.split(slidePathSignature).length !== 2)
      throw new Error(`Slidev static path generator signature changed: ${id}`);
    return code.replace(
      slidePathSignature,
      `return (${slidePathSignature.slice(7)}) + (window.__slidockStaticEntry ? '/' : '')`,
    );
  }

  if (file === 'setup/main.ts') {
    if (code.split('app.use(router)').length !== 2)
      throw new Error(`Slidev static router installation signature changed: ${id}`);
    return (
      "import { installStaticRouter } from '/@lab/static-router';\n" +
      code.replace('app.use(router)', 'installStaticRouter(router)\n  app.use(router)')
    );
  }

  if (file === 'composables/useNav.ts' || file === 'logic/route.ts' || file === 'setup/root.ts') {
    const expected = file === 'composables/useNav.ts' ? 3 : 1;
    if ([...code.matchAll(querySignature)].length !== expected)
      throw new Error(`Slidev static query/hash signature changed: ${id}`);
    return code.replace(
      querySignature,
      '$1hash: window.__slidockStaticEntry ? router.currentRoute.value.hash : undefined,$1query: {$2...router.currentRoute.value.query',
    );
  }
}

const presenterRoutes = ['/entry', '/overview', '/notes', '/notes-edit'];
const printRoutes = ['/print', '/presenter/print'];

export function staticEntryPaths({ deckId, pageCount, features }: SlidockStaticEntry): string[] {
  const routes = [''];
  for (let page = 1; page <= pageCount; page++) routes.push(`${page}/`);
  if (features.presenter) {
    routes.push(...presenterRoutes.map((route) => route.slice(1) + '/'), 'presenter/');
    for (let page = 1; page <= pageCount; page++) routes.push(`presenter/${page}/`);
  }
  if (features.print) routes.push(...printRoutes.map((route) => route.slice(1) + '/'));
  if (features.browserExporter) {
    routes.push('export/');
    for (let page = 1; page <= pageCount; page++) routes.push(`export/${page}/`);
  }
  return routes.map((route) => `${deckId}/${route}index.html`);
}

export const staticRouterSource = `
import { staticEntry } from '/@lab/selection';
export function installStaticRouter(router) {
  if (staticEntry === undefined) return;
  const { pageCount, features } = staticEntry;
  const native = window.parent !== window && new URLSearchParams(location.search).get('nativeProtocol') === '1';

  router.beforeEach((to) => {
    if (native && to.redirectedFrom) return false;
    let path = to.path.replace(/\\/$/, '');
    if (path === '') path = '/1';
    if (path === '/presenter' && features.presenter) path = '/presenter/1';
    const numbered = /^(?:\\/(presenter|export))?\\/([1-9][0-9]*)$/.exec(path);
    if (numbered) {
      const [, family, page] = numbered;
      if (Number(page) > pageCount) return false;
      if (family === 'presenter' && (native || !features.presenter)) return false;
      if (family === 'export' && (native || !features.browserExporter)) return false;
    } else {
      if (native) return false;
      const presenter = features.presenter && ${JSON.stringify(presenterRoutes)}.includes(path);
      const print = features.print && ${JSON.stringify(printRoutes)}.includes(path);
      const exporter = features.browserExporter && path === '/export';
      if (!presenter && !print && !exporter) return false;
    }
    path += '/';
    if (path !== to.path) return { path, query: to.query, hash: to.hash, replace: true };
  });
}
`;

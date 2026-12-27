import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile, writeFile, mkdir, readdir, stat, rm, rmdir } from 'node:fs/promises';
import { resolve, dirname, relative, join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import { injectHomeConfig, injectSiteBase } from './home-config.js';
import { injectSlideNavigationConfig } from './slide-navigation-config.js';
import { normalizeBasePath, withBasePath } from './base-path.js';
import {
  createFrontendEntryPlugin,
  frontendEntryId,
  frontendEntryResolvedId,
  resolveFrontendVue,
} from './frontend-entry.js';
import { categoriesForDecks, discoverDecks, encodeDeckPath, publicFrontmatter } from './catalog.js';
import { compileContract, stableJson } from './profile-contract.js';
import {
  loadSlidevParser,
  normalizeModulePath,
  resolveRuntime,
  slidevBuildPaths,
} from '@slidock/slidev-adapter/runtime';
import { nativePlayerManifest } from '@slidock/slidev-adapter/native-manifest';
import {
  deckEntry,
  nativePlayerDocument,
  publicRouting,
  staticFavicon,
  staticNotFound,
  validateStaticDeckId,
  writeStaticEntries,
} from './static-entries.js';
import {
  checkStaticRouteSetup,
  patchNavControls,
  patchSlidevHtmlEntry,
  patchSlidevImageImports,
  patchStaticSources,
  patchStaticRuntimeModule,
  rewriteSlidevImports,
  staticEntryFeatures,
  staticEntryPaths,
  staticRouterSource,
  stripPrivateSlideData,
} from '@slidock/slidev-adapter/static-runtime';
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- internal engine job bag
type EngineJob = Record<string, any>;

export async function buildGraph(
  job: EngineJob,
  buildProfiles?: (job: EngineJob) => Promise<unknown>,
): Promise<unknown> {
  const temporaryRoots = new Set<string>();
  try {
    return await buildGraphInternal(job, buildProfiles, temporaryRoots);
  } finally {
    for (const root of temporaryRoots) {
      await rm(root, { recursive: true, force: true });
      await rmdir(dirname(root)).catch((error: NodeJS.ErrnoException) => {
        // Other jobs can still own siblings; never remove the shared parent recursively.
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code!)) throw error;
      });
    }
  }
}

async function buildGraphInternal(
  job: EngineJob,
  buildProfiles: ((job: EngineJob) => Promise<unknown>) | undefined,
  temporaryRoots: Set<string>,
): Promise<unknown> {
  const groupJob = job.group || null;
  const sourceRoot = normalizeModulePath(resolve(job.sourceRoot));
  const workDir = normalizeModulePath(resolve(job.workDir));
  const frontendRoot = normalizeModulePath(resolve(job.frontendRoot));
  const frontendEntry = normalizeModulePath(
    resolve(job.frontendEntry ?? join(frontendRoot, 'home.ts')),
  );
  const basePath = normalizeBasePath(job.basePath);
  const isStatic = job.nativePlayback === 'static';
  const frontendModules = new Set([frontendEntry, frontendEntryId, frontendEntryResolvedId]);
  const theme = normalizeModulePath(resolve(groupJob?.profile.theme || job.theme));
  const dependencyRoot = resolve(groupJob?.profile.dependencyRoot || job.dependencyRoot);
  const syncBootstrap = job.bootstrap !== 'tla';
  const artifactRoot = workDir;
  const outDir = join(workDir, 'site');
  let viteRoot = join(workDir, 'vite-root');
  const {
    cliRequire,
    cliVersion,
    clientVersion,
    api: { resolveOptions, ViteSlidevPlugin },
  } = await resolveRuntime(dependencyRoot);
  const { build } = await import(pathToFileURL(cliRequire.resolve('vite')).href);
  const discovered = groupJob?.decks || job.decks || (await discoverDecks(sourceRoot));
  const themePackage = JSON.parse(await readFile(join(theme, 'package.json'), 'utf8'));
  const publicTheme = `${themePackage.name}@${themePackage.version}`;
  const assetBase = groupJob?.assetBase || basePath;
  const homeLink = normalizeModulePath(join(frontendRoot, 'SlideHomeLink.vue'));
  const ids = discovered.map((deck: any) => deck.id);
  const started = performance.now();
  const decks: any[] = [];

  function handler(hook: any): any {
    return typeof hook === 'function' ? hook : hook?.handler;
  }
  function codeOf(result: unknown): string | undefined {
    return typeof result === 'string' ? result : (result as any)?.code;
  }
  const scopedNames = new Set(['slidev:loader', 'unplugin-vue-markdown', 'slidev:layout-wrapper']);
  for (const sourceDeck of discovered) {
    const { id, entry, categoryPath } = sourceDeck;
    const options: any = await resolveOptions(
      { entry, theme, withoutNotes: true, routerMode: 'history' },
      'build',
    );
    if (groupJob && stableJson(compileContract(options)) !== stableJson(groupJob.compile))
      throw new Error(`Deck ${id} no longer matches its probed compile/setup compatibility group`);
    const context = isStatic
      ? {
          version: 1,
          basePath,
          deckId: id,
          pageCount: options.data.slides.length,
          features: staticEntryFeatures(options.utils.define),
        }
      : undefined;
    if (isStatic) {
      validateStaticDeckId(id);
      checkStaticRouteSetup(options.roots, id);
    }
    const frontmatter = publicFrontmatter(options.data.headmatter);
    for (const slide of options.data.slides) stripPrivateSlideData(slide);
    const paths = slidevBuildPaths(
      options,
      cliVersion,
      join(artifactRoot, 'cache', isStatic ? String(decks.length) : id),
      viteRoot,
    );
    const relocated = normalizeModulePath(paths.viteRoot) !== normalizeModulePath(viteRoot);
    if (decks.length && relocated)
      throw new Error(
        'Slidev import.meta.glob requires all decks in a shared build on the same drive',
      );
    // Only roots moved below the deck are temporary; never the build workspace itself.
    if (relocated) temporaryRoots.add(paths.viteRoot);
    options.userRoot = paths.userRoot;
    viteRoot = paths.viteRoot;
    await mkdir(options.userRoot, { recursive: true });
    const plugins = ((await ViteSlidevPlugin(options)) as any[]).flat(Infinity).filter(Boolean);
    const sourceIds = new Set(
      options.data.slides.flatMap((slide: any, i: number) =>
        ['md', 'frontmatter'].map(
          (type: string) =>
            `${normalizeModulePath(slide.source.filepath)}__slidev_${i + 1}.${type}`,
        ),
      ),
    );
    decks.push({
      id,
      context,
      cover: sourceDeck.cover,
      categoryPath,
      title: sourceDeck.title,
      order: sourceDeck.order ?? 0,
      frontmatter,
      options,
      plugins,
      sourceIds,
      prefix: `/@lab/decks/${encodeDeckPath(id)}`,
    });
  }
  const base = decks[0];
  if (
    isStatic &&
    !groupJob &&
    decks.some(
      (deck: any) => stableJson(deck.context.features) !== stableJson(base.context.features),
    )
  ) {
    // A shared Slidev runtime has one set of compile-time feature switches.
    return buildProfiles!({
      ...job,
      profiles: { default: { dependencyRoot, theme } },
      decks: discovered.map((deck: any) => ({ ...deck, profile: 'default' })),
    });
  }
  const common = base.plugins
    .filter((plugin: any) => !scopedNames.has(plugin.name))
    .map((plugin: any) => {
      if (plugin.name !== 'slidev:context-injection') return plugin;
      const transform = handler(plugin.transform);
      return {
        ...plugin,
        transform: {
          ...plugin.transform,
          handler(this: any, code: string, id: string, ...args: any[]) {
            if (id.startsWith(frontendRoot + '/') || frontendModules.has(id.split('?')[0]))
              return null;
            return transform.call(this, code, id, ...args);
          },
        },
      };
    });
  const sourceOwner = (id: string) =>
    decks.find((deck: any) => deck.sourceIds.has(id.split('?')[0]));
  const namespacedDecks = [...decks].sort(
    (left: any, right: any) => right.prefix.length - left.prefix.length,
  );
  const namespacedOwner = (id: string) =>
    namespacedDecks.find((deck: any) => id.startsWith(`${deck.prefix}/`));
  const loaders = new Map(
    decks.map((deck: any) => [deck.id, deck.plugins.find((p: any) => p.name === 'slidev:loader')]),
  );
  const deckImports = (name: string) =>
    `{${decks
      .map((deck: any) => {
        const key = JSON.stringify(deck.id);
        return `${isStatic ? `[${key}]` : key}: () => import(${JSON.stringify(`${deck.prefix}/${name}`)})`;
      })
      .join(',')}}`;
  const activeImports = (name: string) =>
    `const loaders = ${deckImports(name)};\nconst value = await loaders[deckId]();\n`;
  const selectionCode = `
export const deckIds = ${JSON.stringify(ids)};
export const siteBase = ${JSON.stringify(basePath)};
${
  isStatic
    ? `
import { isSlidockStaticEntry } from ${JSON.stringify(normalizeModulePath(fileURLToPath(import.meta.resolve('@slidock/protocol/contracts'))))};
export const staticEntry = window.__slidockStaticEntry;
if (staticEntry !== undefined && (!isSlidockStaticEntry(staticEntry) ||
    staticEntry.basePath !== siteBase || !deckIds.includes(staticEntry.deckId))) {
  throw new Error('Invalid Slidock static entry');
}
export const deckId = staticEntry?.deckId;
`
    : `
const mountedPathname = location.pathname.startsWith(siteBase) ? '/' + location.pathname.slice(siteBase.length) : location.pathname;
const pathname = mountedPathname.split('/').map(segment => decodeURIComponent(segment)).join('/');
export const deckId = [...deckIds].sort((a, b) => b.length - a.length).find(id => pathname.startsWith('/' + id + '/'));
`
}
export const deckBase = deckId ? siteBase + deckId.split('/').map(encodeURIComponent).join('/') + '/' : siteBase;
`;
  const adapter = {
    name: 'lab:independent-decks',
    enforce: 'pre',
    resolveId: {
      order: 'pre',
      async handler(this: any, id: string, importer: string | undefined) {
        if (id.startsWith('/@lab/') || id.startsWith('/@slidev/') || sourceOwner(id)) return id;
        if (importer && frontendModules.has(importer.split('?')[0])) {
          // Custom UI dependencies can live anywhere; directory-wide exclusions
          // would also disable context injection in neighboring slide components.
          const resolved = await this.resolve(id, importer, { skipSelf: true });
          if (resolved && !resolved.external) frontendModules.add(resolved.id.split('?')[0]);
          return resolved;
        }
      },
    },
    async load(this: any, id: string) {
      if (id === '/@lab/selection') return selectionCode;
      if (id === '/@lab/static-router') return staticRouterSource;
      if (id === '/@lab/entry')
        return `
import { deckIds, deckId } from '/@lab/selection';
import { showStartupError } from ${JSON.stringify(normalizeModulePath(join(frontendRoot, 'startup-error.ts')))};
${
  syncBootstrap
    ? `async function boot() {
  const configs = await (${deckImports('configs')})[deckId]();
  const selected = await (${deckImports('slides')})[deckId]();
  globalThis.__slidevLabData = { configs: configs.default, slides: selected.slides };
  window.__slidevLab = { deckId, runtimeVersion: ${JSON.stringify(cliVersion)}, theme: ${JSON.stringify(publicTheme)} };
  await import('@slidev/client/main.ts');
}
if (deckId) boot().catch(showStartupError);
else {`
    : `if (deckId) {
  window.__slidevLab = { deckId, runtimeVersion: ${JSON.stringify(cliVersion)}, theme: ${JSON.stringify(publicTheme)} };
  await import('@slidev/client/main.ts');
} else {`
}
  document.title = 'Slidock';
  import(${JSON.stringify(frontendEntryId)}).catch(showStartupError);
}
`;
      if (id === '/@slidev/configs')
        return syncBootstrap
          ? `export default globalThis.__slidevLabData.configs;`
          : `import { deckId } from '/@lab/selection';\n${activeImports('configs')}export default value.default;`;
      if (id === '/@slidev/slides')
        return syncBootstrap
          ? `export const slides = globalThis.__slidevLabData.slides;`
          : `import { deckId } from '/@lab/selection';\n${activeImports('slides')}export const slides = value.slides;`;
      if (id === '/@slidev/title-renderer')
        return `import { defineAsyncComponent } from 'vue';\nimport { deckId } from '/@lab/selection';\nconst loaders = ${deckImports('title-renderer.md')};\nexport default defineAsyncComponent(loaders[deckId]);`;
      const deck = namespacedOwner(id) || sourceOwner(id);
      if (deck) {
        const original = id.startsWith(deck.prefix) ? id.replace(deck.prefix, '/@slidev') : id;
        const result = await handler(loaders.get(deck.id).load).call(this, original);
        let code = codeOf(result);
        if (code !== undefined) {
          const sourceMatch = original.match(/__slidev_(\d+)\.frontmatter$/);
          if (sourceMatch) {
            const slide = deck.options.data.slides[+sourceMatch[1] - 1];
            code = patchSlidevImageImports(
              code,
              original,
              slide.source.filepath,
              { ...deck.options.data.headmatter.defaults, ...slide.frontmatter },
              slide.images || slide.source.images || [],
            );
          }
          return { code: rewriteSlidevImports(code, deck.prefix), map: { mappings: '' } };
        }
      }
      if (id.startsWith('/@slidev/')) return handler(loaders.get(base.id).load).call(this, id);
    },
    transform: {
      order: 'pre',
      handler(code: string, id: string) {
        const clientRoot = base.options.clientRoot;
        const staticPatched = isStatic
          ? patchStaticSources(code, id, clientRoot, clientVersion)
          : undefined;
        code = staticPatched ?? code;
        return (
          patchNavControls({ code, id, clientRoot, clientVersion, homeLink }) ??
          patchStaticRuntimeModule({ code, id, clientRoot }) ??
          staticPatched
        );
      },
    },
  };

  // Each deck retains the stock Markdown and layout transforms. Shared physical
  // client/theme files pass through one canonical set of the remaining plugins.
  const scoped = decks.flatMap((deck: any) =>
    deck.plugins
      .filter((plugin: any) => scopedNames.has(plugin.name) && plugin.name !== 'slidev:loader')
      .map((plugin: any) => {
        const transform = handler(plugin.transform);
        return {
          ...plugin,
          name: `${plugin.name}:${deck.id}`,
          transform: {
            ...(typeof plugin.transform === 'object' ? plugin.transform : {}),
            async handler(this: any, code: string, id: string, ...args: any[]) {
              const owner = sourceOwner(id) || namespacedOwner(id);
              if (owner && owner !== deck) return null;
              if (!owner && deck !== base) return null;
              return transform.call(this, code, id, ...args);
            },
          },
        };
      }),
  );

  const chunkGraph: any[] = [];
  const graphPlugin = {
    name: 'lab:graph-evidence',
    generateBundle(_options: any, bundle: Record<string, any>) {
      for (const value of Object.values(bundle))
        if (value.type === 'chunk')
          chunkGraph.push({
            fileName: value.fileName,
            isEntry: value.isEntry,
            isDynamicEntry: value.isDynamicEntry,
            imports: value.imports,
            dynamicImports: value.dynamicImports,
            css: [...(value.viteMetadata?.importedCss || [])],
            assets: [...(value.viteMetadata?.importedAssets || [])],
            modules: Object.keys(value.modules),
          });
    },
  };
  await mkdir(outDir, { recursive: true });
  let html = patchSlidevHtmlEntry(base.options.utils.indexHtml);
  html = html.replace(/<link\b[^>]*\brel=["'](?:shortcut\s+)?icon["'][^>]*>/gi, '');
  if (!isStatic) {
    const favicon = await readFile(fileURLToPath(import.meta.resolve('@slidock/slidock/icon.svg')));
    const nativeBridge = await readFile(
      fileURLToPath(import.meta.resolve('@slidock/protocol/bridge')),
      'utf8',
    );
    // Execute before module/theme listeners, but leave ordinary Web navigation intact.
    html = html.replace(
      '<head>',
      `<head><script>if(window.parent!==window && new URLSearchParams(location.search).get('nativeProtocol')==='1'){${nativeBridge}}</script><link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${favicon.toString('base64')}">`,
    );
  }
  const frontendEntryPlugin = createFrontendEntryPlugin(() => ({ frontendEntry, frontendRoot }));
  let vueEntry;
  try {
    vueEntry = cliRequire.resolve('vue/dist/vue.runtime.esm-bundler.js');
  } catch {
    vueEntry = resolveFrontendVue(frontendEntry);
  }
  await mkdir(workDir, { recursive: true });
  await mkdir(viteRoot, { recursive: true });
  await writeFile(join(viteRoot, 'index.html'), html);
  await build({
    configFile: false,
    root: viteRoot,
    cacheDir: join(workDir, 'vite-cache'),
    base: assetBase,
    publicDir: false,
    plugins: [frontendEntryPlugin, adapter, ...scoped, ...common, graphPlugin],
    build: { outDir, emptyOutDir: true, target: 'esnext', cssCodeSplit: true },
    define: { __VUE_PROD_DEVTOOLS__: false },
    resolve: { alias: [{ find: /^vue$/, replacement: vueEntry }] },
    server: {
      fs: {
        allow: [
          sourceRoot,
          frontendRoot,
          dirname(frontendEntry),
          theme,
          base.options.clientRoot,
          base.options.cliRoot,
        ],
      },
    },
  });
  const ownedAssets = new Set<string>();
  const deckAssets = new Map(
    decks.map((deck: any) => {
      const files = new Set<string>();
      for (const chunk of chunkGraph)
        if (
          chunk.modules.some(
            (id: string) => namespacedOwner(id) === deck || sourceOwner(id) === deck,
          )
        ) {
          for (const file of [chunk.fileName, ...chunk.css, ...chunk.assets]) {
            files.add(file);
            ownedAssets.add(file);
          }
        }
      return [deck.id, [...files].sort()];
    }),
  );
  const manifest = {
    schemaVersion: 1,
    runtimeVersion: cliVersion,
    bootstrap: syncBootstrap ? 'preload-then-sync-facades' : 'active-module-top-level-await',
    routeMode: 'history',
    switching: 'document-navigation',
    notes: 'stripped',
    commonAssets: [],
    decks: decks.map((deck: any) => ({
      id: deck.id,
      runtimeVersion: cliVersion,
      theme: publicTheme,
      profile: groupJob?.assignments[deck.id] || 'default',
      title: deck.title ?? deck.options.data.config.title,
      sourcePath: normalizeModulePath(relative(sourceRoot, deck.options.entry)),
      entry: deckEntry(basePath, deck.id, job.nativePlayback),
      pages: deck.options.data.slides.length,
      assets: deckAssets.get(deck.id),
      revision: createHash('sha256')
        .update(
          JSON.stringify(
            deck.options.data.slides.map((slide: any) => ({
              content: slide.content,
              frontmatter: slide.frontmatter,
            })),
          ),
        )
        .digest('hex'),
      categoryPath: deck.categoryPath,
      frontmatter: deck.frontmatter,
      thumbnail: {
        src: withBasePath(basePath, `/thumbnails/${encodeDeckPath(deck.id)}.png`),
        width: 1200,
        height: 675,
      },
    })),
    ...publicRouting(job.nativePlayback, basePath),
  };
  if (!groupJob) {
    for (const deck of manifest.decks as any[]) {
      deck.assets.push(`thumbnails/${deck.id}.png`);
      deck.assets.sort();
      ownedAssets.add(`thumbnails/${deck.id}.png`);
    }
  }
  const catalog = {
    schemaVersion: 1,
    categories: categoriesForDecks(decks),
    decks: manifest.decks.map(
      ({
        id,
        title,
        entry,
        pages,
        revision,
        categoryPath,
        frontmatter,
        thumbnail,
        runtimeVersion,
        theme,
        profile,
      }) => ({
        id,
        title,
        entry,
        pages,
        revision,
        categoryPath,
        frontmatter,
        thumbnail,
        runtimeVersion,
        theme,
        profile,
      }),
    ),
  };
  const { parseSync } = await loadSlidevParser(dependencyRoot);
  await writeFile(
    join(outDir, 'native-player.json'),
    JSON.stringify(
      nativePlayerDocument(
        job.nativePlayback,
        basePath,
        (await nativePlayerManifest(manifest.decks, sourceRoot, parseSync)) as any,
      ),
      null,
      2,
    ) + '\n',
  );
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(join(outDir, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n');
  const compiledHtml = await readFile(join(outDir, 'index.html'), 'utf8');
  const homeHtml = injectSlideNavigationConfig(
    injectSiteBase(isStatic ? staticFavicon(compiledHtml, basePath) : compiledHtml, basePath),
    job.navigation,
  );
  await writeFile(join(outDir, 'index.html'), homeHtml);
  await writeFile(join(outDir, '404.html'), isStatic ? staticNotFound(basePath) : homeHtml);
  if (isStatic && groupJob) {
    await writeFile(
      join(artifactRoot, 'static-contexts.json'),
      JSON.stringify(decks.map((deck: any) => deck.context)),
    );
  } else if (isStatic) {
    await writeStaticEntries({
      site: outDir,
      entries: decks.map(({ context, cover }: any) => ({ context, cover, html: homeHtml })),
      basePath,
      thumbnails: job.thumbnails,
    });
    for (const [index, deck] of (manifest.decks as any[]).entries()) {
      const paths = staticEntryPaths(decks[index].context);
      deck.assets.push(...paths);
      for (const path of paths) ownedAssets.add(path);
      deck.assets.sort();
    }
  }
  if (!groupJob && job.home !== undefined) {
    await writeFile(join(outDir, 'index.html'), injectHomeConfig(homeHtml, job.home));
  }
  await writeFile(
    join(artifactRoot, 'chunk-graph.json'),
    JSON.stringify(chunkGraph, null, 2) + '\n',
  );
  const files: { path: string; rawBytes: number; gzipBytes: number }[] = [];
  async function walk(dir: string): Promise<void> {
    for (const name of await readdir(dir)) {
      const path = join(dir, name);
      if ((await stat(path)).isDirectory()) await walk(path);
      else {
        const bytes = await readFile(path);
        if (bytes.includes(Buffer.from('PRIVATE_NOTE_')))
          throw new Error(`Private notes leaked: ${path}`);
        files.push({
          path: normalizeModulePath(relative(outDir, path)),
          rawBytes: bytes.length,
          gzipBytes: gzipSync(bytes).length,
        });
      }
    }
  }
  await walk(outDir);
  (manifest as any).commonAssets = files
    .map((file: { path: string }) => file.path)
    .filter((file: string) => !ownedAssets.has(file))
    .sort();
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const manifestBytes = await readFile(join(outDir, 'manifest.json'));
  Object.assign(
    files.find((file) => file.path === 'manifest.json')!,
    { rawBytes: manifestBytes.length, gzipBytes: gzipSync(manifestBytes).length },
  );
  const metrics = {
    elapsedMs: Math.round(performance.now() - started),
    dependencyRoot,
    runtimeVersion: cliVersion,
    totalRawBytes: files.reduce((n: number, f) => n + f.rawBytes, 0),
    totalGzipBytes: files.reduce((n: number, f) => n + f.gzipBytes, 0),
    fileCount: files.length,
    files,
  };
  await writeFile(
    join(artifactRoot, 'build-metrics.json'),
    JSON.stringify(metrics, null, 2) + '\n',
  );
  console.log(
    JSON.stringify({
      outDir,
      elapsedMs: metrics.elapsedMs,
      rawBytes: metrics.totalRawBytes,
      gzipBytes: metrics.totalGzipBytes,
      fileCount: metrics.fileCount,
    }),
  );
  return { site: outDir, manifest, catalog, metrics };
}

import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { normalizeModulePath } from './paths.js';

type GlobRoots = { userRoot: string; roots: string[]; clientRoot: string };
const windowsPath = (path: string) => /^(?:[a-z]:[/\\]|[/\\]{2})/i.test(path);

/** Slidev cannot express import globs across Windows volumes (including UNC shares). */
export function selectSlidevUserRoot(options: GlobRoots, preferred = options.userRoot): string {
  const targets = [options.userRoot, ...options.roots, options.clientRoot];
  const paths = [preferred, ...targets].some(windowsPath) ? win32 : posix;
  const reachable = (root: string) =>
    targets.every(
      (target) =>
        normalizeModulePath(paths.parse(root).root).toLowerCase() ===
          normalizeModulePath(paths.parse(target).root).toLowerCase() &&
        !paths.isAbsolute(paths.relative(root, target)),
    );
  if (!reachable(options.userRoot))
    throw new Error(
      `Slidev import.meta.glob requires the deck, themes, addons and client on the same drive or UNC share. Paths: ${targets.join(', ')}. Move these inputs to one drive and rebuild.`,
    );
  // Keep the build workspace unless it cannot address the input volume. Slidev's
  // fallback writes only its conventional node_modules/.slidev cache in the deck.
  return normalizeModulePath(reachable(preferred) ? preferred : options.userRoot);
}

export function slidevBuildPaths(
  options: GlobRoots,
  cliVersion: string,
  userRoot: string,
  viteRoot: string,
): { userRoot: string; viteRoot: string } {
  if (cliVersion === '52.15.2' && windowsPath(options.userRoot)) {
    // 52 uses virtual glob expressions with base: '/'; Vite's root must equal
    // their userRoot, even on the same drive. 53 uses physical proxy importers.
    const selected = selectSlidevUserRoot(options, viteRoot);
    if (selected !== normalizeModulePath(viteRoot)) {
      const key = createHash('sha256').update(viteRoot).digest('hex').slice(0, 16);
      viteRoot = normalizeModulePath(win32.join(selected, 'node_modules/.slidev/slidock', key));
    }
    return { userRoot: normalizeModulePath(viteRoot), viteRoot: normalizeModulePath(viteRoot) };
  }
  return { userRoot: selectSlidevUserRoot(options, userRoot), viteRoot };
}

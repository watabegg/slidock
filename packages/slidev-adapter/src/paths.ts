/** Slidev resolvers and Vite module IDs use forward slashes, including drive paths. */
export function normalizeModulePath(path: string): string {
  return path.replaceAll('\\', '/');
}

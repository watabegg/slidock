import { createRequire } from 'node:module';
import { normalizeModulePath } from '@slidock/slidev-adapter/runtime';
import { join } from 'node:path';

export const frontendEntryId = '/@slidock/home-entry.js';
export const frontendEntryResolvedId = '\0slidock:home-entry';

export function resolveFrontendVue(frontendEntry: string) {
  try {
    return createRequire(frontendEntry).resolve('vue/dist/vue.runtime.esm-bundler.js');
  } catch {
    return createRequire(import.meta.url).resolve('vue/dist/vue.runtime.esm-bundler.js');
  }
}

/** Keep mounting boilerplate inside the framework; Vue owns component HMR. */
export function createFrontendEntryPlugin(
  getOptions: () => { frontendEntry: string; frontendRoot: string },
) {
  return {
    name: 'slidock:home-entry',
    resolveId(id: string) {
      if (id === frontendEntryId) return frontendEntryResolvedId;
    },
    load(id: string) {
      if (id !== frontendEntryResolvedId) return;
      const { frontendEntry, frontendRoot } = getOptions();
      if (!frontendEntry.endsWith('.vue'))
        return `import ${JSON.stringify(normalizeModulePath(frontendEntry))};`;
      return [
        `import { createApp } from 'vue';`,
        `import Page from ${JSON.stringify(normalizeModulePath(frontendEntry))};`,
        `import ${JSON.stringify(normalizeModulePath(join(frontendRoot, 'style.css')))};`,
        `import ${JSON.stringify(normalizeModulePath(join(frontendRoot, 'site.css')))};`,
        `createApp(Page).mount('#app');`,
      ].join('\n');
    },
  };
}

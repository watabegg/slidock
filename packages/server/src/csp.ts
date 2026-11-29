import { parse as parseSfc } from '@vue/compiler-sfc/dist/compiler-sfc.esm-browser.js';
import { templateElements } from './compiler-policy.js';

export function deckDocumentCsp(inlineScriptHashes: readonly string[]): string {
  const sources = ["'self'", ...inlineScriptHashes.map((hash) => `'sha256-${hash}'`)];
  return `script-src ${sources.join(' ')}; script-src-attr 'none'; object-src 'none'; base-uri 'self'`;
}

/** Hash the trusted runtime document before deck-specific markup is inserted. */
export async function deckDocumentCspFromRuntimeHtml(runtimeHtml: string): Promise<string> {
  const { descriptor } = parseSfc(`<template><div v-pre>${runtimeHtml}</div></template>`, {
    sourceMap: false,
  });
  const scripts = templateElements(descriptor.template?.ast?.children ?? [], (element) => {
    const tag = element.tag.toLowerCase();
    return tag === 'template' || tag === 'noscript';
  });
  const bootstrapSources = new Set<string>();
  for (const element of scripts) {
    if (
      element.tag.toLowerCase() !== 'script' ||
      element.props.some((prop) => prop.type === 6 && prop.name.toLowerCase() === 'src')
    )
      continue;
    // CSP hashes the script text after the HTML parser normalizes line endings.
    const source = element.children
      .map((child) => child.loc.source)
      .join('')
      .replace(/\r\n?/g, '\n');
    if (source.trim()) bootstrapSources.add(source);
  }
  const encoder = new TextEncoder();
  const hashes = await Promise.all(
    [...bootstrapSources].map(async (source) => {
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(source)));
      return btoa(String.fromCharCode(...bytes));
    }),
  );
  return deckDocumentCsp(hashes);
}

import { parse as parseSfc } from '@vue/compiler-sfc/dist/compiler-sfc.esm-browser.js';
import type { SFCTemplateBlock } from '@vue/compiler-sfc';

export const COMPILER_POLICY_VERSION = 2;

export class DeckCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeckCompileError';
  }
}

const URL_ATTRIBUTES = new Set([
  'action',
  'background',
  'cite',
  'data',
  'formaction',
  'href',
  'longdesc',
  'manifest',
  'poster',
  'src',
  'usemap',
  'xlink:href',
]);
const ACTIVE_DATA_TYPE =
  /^(?:text\/(?:html|javascript|ecmascript)|application\/(?:javascript|ecmascript)|[\w.+-]+\/(?:xml|[\w.+-]+\+xml))$/i;

export function isRestrictedUrl(value: string): boolean {
  const normalized = value.replace(/[\s\p{Cc}]/gu, '').toLowerCase();
  return (
    /^(?:javascript|vbscript):/.test(normalized) ||
    (normalized.startsWith('data:') &&
      ACTIVE_DATA_TYPE.test(normalized.slice(5).split(/[;,]/, 1)[0]))
  );
}

function hasRestrictedSrcset(value: string): boolean {
  // A candidate URL can contain commas (including the data: separator).
  // Commas after its descriptors, or at the end of the URL token, start a new candidate.
  const candidate = /[,\t\n\f\r ]*([^ \t\n\f\r ,][^ \t\n\f\r ]*)/uy;
  const descriptors = /(?:[^,(]|\([^)]*(?:\)|$))*(?:,|$)/uy;
  while (true) {
    const match = candidate.exec(value);
    if (!match) return false;
    if (isRestrictedUrl(match[1])) return true;
    if (match[1].endsWith(',')) continue;
    descriptors.lastIndex = candidate.lastIndex;
    descriptors.exec(value);
    candidate.lastIndex = descriptors.lastIndex;
  }
}

type TemplateNode = NonNullable<SFCTemplateBlock['ast']>['children'][number];
type TemplateElement = Extract<TemplateNode, { type: 1 }>;

/** The Vue parser applies the same attribute entity decoding as template compilation. */
export function* templateElements(
  nodes: readonly TemplateNode[],
  skipChildren: (element: TemplateElement) => boolean = () => false,
): Generator<TemplateElement> {
  for (const node of nodes) {
    if (node.type !== 1) continue;
    yield node;
    if (!skipChildren(node)) yield* templateElements(node.children, skipChildren);
  }
}

export function assertCompilerPolicy(markup: string, slideNo: number): void {
  const { descriptor } = parseSfc('<template>\n' + markup + '\n</template>', { sourceMap: false });
  const children = descriptor.template?.ast?.children ?? [];
  for (const element of templateElements(children)) {
    const tag = element.tag.toLowerCase();
    if (tag === 'script' || tag === 'object' || tag === 'embed') {
      throw new DeckCompileError(
        `Slide ${slideNo} contains a <${tag}> block, which the Workers compiler does not support`,
      );
    }

    for (const prop of element.props) {
      // Vue directives belong to the trusted author and are compiled into Vue behavior.
      if (prop.type !== 6) continue;
      const name = prop.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc') {
        throw new DeckCompileError(`Slide ${slideNo} contains an unsupported ${name} attribute`);
      }
      const value = prop.value?.content ?? '';
      const restricted =
        name === 'srcset' || name === 'imagesrcset'
          ? hasRestrictedSrcset(value)
          : name === 'ping'
            ? value.split(/[\t\n\f\r ]+/u).some(isRestrictedUrl)
            : URL_ATTRIBUTES.has(name) && isRestrictedUrl(value);
      if (restricted) {
        throw new DeckCompileError(`Slide ${slideNo} contains an unsupported URL in ${name}`);
      }
    }
  }
}

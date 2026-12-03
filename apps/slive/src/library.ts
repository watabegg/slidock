import { createCatalogClient, createPaginatedCatalogSource } from '@slidock/slidock/client';
import {
  isResourcePathWithinBase,
  type CatalogDeck,
  type JsonValue,
} from '@slidock/protocol/contracts';
import type { LibraryViewModel, LibraryCard } from './contract';

const text = (value: JsonValue | undefined): string =>
  Array.isArray(value)
    ? value.map(text).filter(Boolean).join('、')
    : typeof value === 'string' || typeof value === 'number'
      ? String(value)
      : '';

export function mountLibrary(options: {
  origin: string;
  basePath: string;
  decks: NativeDeck[];
  render: (vm: LibraryViewModel) => void;
  titlesChanged: () => void;
}) {
  const search = document.querySelector<HTMLInputElement>('#library-search');
  let selected: string | null = null;
  let selectedDeckId: string | null = null;
  let openingDeckId: string | null = null;
  let catalog = new Map<string, CatalogDeck>();
  let status: LibraryViewModel['status'] = 'loading';
  let generation = 0;
  const categories = new Map<string, { label: string; count: number }>();
  const catalogUrl = new URL(`${options.basePath}catalog.json`, options.origin);
  const client = createCatalogClient(
    createPaginatedCatalogSource({
      url: catalogUrl.href,
      fetch: async (input) => {
        const url = new URL(String(input));
        const body = await window.__TAURI__.core.invoke('catalog_page', {
          cursor: url.searchParams.get('cursor'),
        });
        return new Response(body, { headers: { 'content-type': 'application/json' } });
      },
    }),
  );

  function draw(): void {
    const query = (search?.value ?? '').trim().toLocaleLowerCase();
    const groups = new Map<string, LibraryViewModel['groups'][number]>();
    categories.clear();
    for (const deck of options.decks) {
      const item = catalog.get(deck.id);
      const path = item?.categoryPath ?? [];
      const key = JSON.stringify(path);
      const label = path.length ? path.join(' / ') : '未分類';
      const count = (categories.get(key)?.count ?? 0) + 1;
      categories.set(key, { label, count });
      if (selected !== null && selected !== key) continue;
      const matches = [
        deck.id,
        item?.title,
        ...path,
        ...Object.values(item?.frontmatter ?? {}).map(text),
      ]
        .join(' ')
        .toLocaleLowerCase()
        .includes(query);
      if (!matches) continue;
      let group = groups.get(key);
      if (!group) {
        group = { key, label, cards: [] };
        groups.set(key, group);
      }
      group.cards.push({
        deckId: deck.id,
        title: item?.title || deck.id,
        thumbnailUrl: thumbnail(item),
        description: text(item?.frontmatter.subtitle || item?.frontmatter.description),
        author: text(item?.frontmatter.author),
        date: text(item?.frontmatter.date),
        pages: deck.clickTotals.length,
      } satisfies LibraryCard);
    }
    options.render({
      status,
      categories: [
        { key: null, label: 'すべて', count: options.decks.length, current: selected === null },
        ...Array.from(categories, ([key, value]) => ({ ...value, key, current: key === selected })),
      ],
      groups: [...groups.values()],
      selectedDeckId,
      openingDeckId,
    });
  }

  function thumbnail(item: CatalogDeck | undefined): string | null {
    if (!item) return null;
    try {
      const input = item.thumbnail.src;
      const rawPath = input.split(/[?#]/, 1)[0].replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '');
      const pathname = rawPath.startsWith('/') ? rawPath : options.basePath + rawPath;
      if (!isResourcePathWithinBase(pathname, options.basePath)) return null;
      const src = new URL(input, catalogUrl);
      // Custom-scheme URLs have opaque origins in some WebViews.
      if (
        src.protocol === catalogUrl.protocol &&
        src.host === catalogUrl.host &&
        isResourcePathWithinBase(src.pathname, options.basePath) &&
        !src.username &&
        !src.password
      )
        return src.href;
    } catch {
      // The card can still open using its registry entry.
    }
    return null;
  }

  async function load(): Promise<void> {
    const request = ++generation;
    status = 'loading';
    draw();
    try {
      const result = await client.getCatalog({ signal: AbortSignal.timeout(12000) });
      if (request !== generation) return;
      catalog = new Map(result.decks.map((deck) => [deck.id, deck]));
      status = 'ready';
    } catch {
      if (request !== generation) return;
      status = 'error';
    }
    options.titlesChanged();
    draw();
  }

  search?.addEventListener('input', draw);
  void load();
  return {
    retry: load,
    title: (id: string) => catalog.get(id)?.title || id,
    selectCategory(button: HTMLButtonElement): void {
      const category = button.dataset.libraryCategory;
      if (category === undefined || (category && !categories.has(category))) return;
      selected = category || null;
      draw();
      document.querySelector('.library-content')?.scrollTo({ top: 0 });
    },
    update(selection: string | null, opening: string | null): void {
      if (selectedDeckId === selection && openingDeckId === opening) return;
      selectedDeckId = selection;
      openingDeckId = opening;
      draw();
    },
    focus(id: string | null): void {
      const card = [...document.querySelectorAll<HTMLElement>('.deck-card[data-deck-id]')].find(
        (element) => element.dataset.deckId === id,
      );
      (card ?? search)?.focus();
    },
  };
}

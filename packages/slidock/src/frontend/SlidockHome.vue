<script setup lang="ts">
import { computed, useId } from 'vue';
import { getSiteBasePath, selectCatalogDecks } from '@slidock/slidock/client';
import type { Catalog, CatalogCategory, CatalogDeck, JsonValue } from '@slidock/slidock/client';
import type { VNode } from 'vue';
import type { CatalogDeckSort } from '@slidock/slidock/client';
import SlideCard from './SlideCard.vue';
import CategoryNav from './CategoryNav.vue';
import CatalogListbox from './CatalogListbox.vue';

const brandIcon = new URL('./assets/slidock.svg', import.meta.url).href;
const props = withDefaults(
  defineProps<{
    catalog: Catalog | null;
    title?: string;
    logo?: string | false;
    homeHref?: string;
    categoryLabels?: Record<string, string>;
    deckHref?: (deck: CatalogDeck) => string;
    controls?: boolean;
    pending?: boolean;
    error?: unknown;
    colorScheme?: 'auto' | 'light' | 'dark';
  }>(),
  {
    title: 'Slidock',
    logo: undefined,
    controls: true,
    pending: false,
    error: undefined,
    colorScheme: 'auto',
  },
);
const emit = defineEmits<{ retry: [] }>();
const homeHref = computed(() => props.homeHref ?? getSiteBasePath());
const selected = defineModel<string>('category', { default: '' });
const query = defineModel<string>('query', { default: '' });
const tag = defineModel<string>('tag', { default: '' });
const sort = defineModel<CatalogDeckSort>('sort', { default: 'catalog' });
const listId = `slidock-slides-${useId()}`;
const allDecks = computed(() => props.catalog?.decks ?? []);
const categories = computed(() => props.catalog?.categories ?? []);
const categoryLabel = (id: string) =>
  props.categoryLabels?.[id] ?? categories.value.find((category) => category.id === id)?.name ?? id;
const decks = computed(() =>
  selectCatalogDecks(allDecks.value, {
    query: query.value,
    category: selected.value,
    tag: tag.value,
    sort: sort.value,
  }),
);
const tagValues = (value: JsonValue | undefined): string[] => {
  if (value === undefined || value === null || typeof value === 'boolean') return [];
  if (typeof value === 'string' || typeof value === 'number') return [String(value)];
  if (Array.isArray(value)) return value.flatMap(tagValues);
  return Object.values(value).flatMap(tagValues);
};
const tagCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const deck of allDecks.value) {
    for (const value of new Set(tagValues(deck.frontmatter.tags))) {
      if (!value.trim()) continue;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return counts;
});
const tagOptions = computed(() => [
  { value: '', label: 'すべて', count: allDecks.value.length },
  ...Array.from(tagCounts.value)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([value, count]) => ({ value, label: value, count })),
]);
const sortOptions: { value: CatalogDeckSort; label: string }[] = [
  { value: 'catalog', label: '登録順' },
  { value: 'title', label: 'タイトル順' },
  { value: 'date', label: '新しい順' },
];
const categoryCounts = computed(() => {
  const counts: Record<string, number> = {};
  for (const category of categories.value) {
    counts[category.id] = allDecks.value.filter((deck) => {
      const path = deck.categoryPath.join('/');
      return path === category.id || path.startsWith(`${category.id}/`);
    }).length;
  }
  return counts;
});
const parentLabel = (id: string): string => {
  const parts = id.split('/');
  return parts
    .slice(0, -1)
    .map((_, index) => categoryLabel(parts.slice(0, index + 1).join('/')))
    .join(' / ');
};
const groups = computed(() => {
  if (sort.value !== 'catalog') {
    return decks.value.length
      ? [
          {
            id: selected.value,
            label: selected.value ? categoryLabel(selected.value) : '資料',
            parent: selected.value ? parentLabel(selected.value) : '',
            decks: decks.value,
          },
        ]
      : [];
  }
  const result = new Map<string, CatalogDeck[]>();
  for (const deck of decks.value) {
    const category = deck.categoryPath.join('/');
    const group = result.get(category) ?? [];
    group.push(deck);
    result.set(category, group);
  }
  return Array.from(result, ([id, items]) => ({
    id,
    label: id ? categoryLabel(id) : '未分類',
    parent: id ? parentLabel(id) : '',
    decks: items,
  }));
});
const filtered = computed(() => !!(query.value || selected.value || tag.value));
const hrefFor = (deck: CatalogDeck) => props.deckHref?.(deck) ?? deck.entry;
const selectCategory = (category: string) => {
  selected.value = category;
};
const setQuery = (value: string) => {
  query.value = value;
};
const setTag = (value: string) => {
  tag.value = value;
};
const setSort = (value: CatalogDeckSort) => {
  sort.value = value;
};
const clearFilters = () => {
  query.value = '';
  selected.value = '';
  tag.value = '';
};
const reasonPhrases: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  408: 'Request Timeout',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};
const errorCode = computed(() => {
  const error = props.error as { name?: unknown; status?: unknown } | null;
  if (!error || typeof error !== 'object' || error.name !== 'CatalogClientError') return '';
  if (typeof error.status !== 'number') return '';
  return `${error.status} ${reasonPhrases[error.status] ?? ''}`.trim();
});
const state = computed<'ready' | 'loading' | 'error'>(() =>
  props.catalog ? 'ready' : props.error != null && !props.pending ? 'error' : 'loading',
);
defineSlots<{
  brand?(props: { title: string; href: string }): VNode[];
  nav?(): VNode[];
  header?(): VNode[];
  toolbar?(props: {
    query: string;
    tag: string;
    sort: CatalogDeckSort;
    category: string;
    setQuery: (value: string) => void;
    setTag: (value: string) => void;
    setSort: (value: CatalogDeckSort) => void;
    setCategory: (value: string) => void;
  }): VNode[];
  sidebar?(props: {
    categories: CatalogCategory[];
    selected: string;
    select: (category: string) => void;
  }): VNode[];
  'category-heading'?(props: { id: string; label: string; decks: CatalogDeck[] }): VNode[];
  card?(props: { deck: CatalogDeck; href: string }): VNode[];
  empty?(props: { reason: 'catalog' | 'filters' }): VNode[];
  loading?(): VNode[];
  error?(props: { error: unknown; retry: () => void }): VNode[];
  footer?(): VNode[];
}>();
</script>
<template>
  <div class="library" v-bind="{ 'data-color-scheme': colorScheme }">
    <a class="skip-link" :href="`#${listId}`">資料一覧へ</a>
    <header class="library-header">
      <nav class="navbar" aria-label="メインナビゲーション">
        <slot name="brand" :title="title" :href="homeHref">
          <a class="brand" :href="homeHref">
            <img v-if="logo !== false" :src="logo ?? brandIcon" width="34" height="34" alt="" />
            <span>{{ title }}</span>
          </a>
        </slot>
        <a class="slides-link" :href="`#${listId}`">資料</a>
        <div v-if="$slots.nav" class="navbar-links"><slot name="nav" /></div>
      </nav>
    </header>
    <slot name="header" />
    <div v-if="state === 'loading'" :id="listId" class="library-layout">
      <div class="category-skeleton" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
      <main class="library-main" aria-label="資料一覧">
        <slot name="loading">
          <p class="catalog-state loading-line" role="status">
            <span class="spinner" aria-hidden="true"></span>資料一覧を読み込み中
          </p>
          <div class="deck-grid skeleton-grid" aria-hidden="true">
            <div v-for="index in 3" :key="index" class="deck-card skeleton-card">
              <div class="deck-preview"></div>
              <div class="deck-info"><span></span><span></span></div>
            </div>
          </div>
        </slot>
      </main>
    </div>
    <div v-else-if="state === 'error'" :id="listId" class="library-layout state-only">
      <main class="library-main" aria-label="資料一覧">
        <slot name="error" :error="error" :retry="() => emit('retry')">
          <div class="catalog-state state-message" role="alert">
            <p>資料一覧を取得できませんでした</p>
            <code v-if="errorCode">{{ errorCode }}</code>
            <button type="button" class="button primary" @click="emit('retry')">再試行</button>
          </div>
        </slot>
      </main>
    </div>
    <div v-else-if="!allDecks.length" :id="listId" class="library-layout state-only">
      <main class="library-main" aria-label="資料一覧">
        <slot name="empty" reason="catalog">
          <div class="empty-library state-message"><p>資料がありません</p></div>
        </slot>
      </main>
    </div>
    <div v-else :id="listId" class="library-layout" :class="{ 'default-sidebar': !$slots.sidebar }">
      <slot name="sidebar" :categories="categories" :selected="selected" :select="selectCategory">
        <CategoryNav
          v-model="selected"
          :categories="categories"
          :total="allDecks.length"
          :labels="categoryLabels"
          :counts="categoryCounts"
        />
      </slot>
      <main class="library-main" aria-label="資料一覧">
        <div v-if="controls || $slots.toolbar" class="library-toolbar">
          <slot
            name="toolbar"
            :query="query"
            :tag="tag"
            :sort="sort"
            :category="selected"
            :set-query="setQuery"
            :set-tag="setTag"
            :set-sort="setSort"
            :set-category="selectCategory"
          >
            <div v-if="controls" class="catalog-controls">
              <label class="field search-field">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="10" cy="10" r="6" />
                  <path d="m15 15 5 5" />
                </svg>
                <input
                  v-model="query"
                  type="search"
                  placeholder="資料を検索"
                  aria-label="資料を検索"
                  autocomplete="off"
                />
              </label>
              <CatalogListbox
                v-if="tagCounts.size"
                v-model="tag"
                label="タグ"
                accessible-name="タグで絞り込み"
                :options="tagOptions"
              />
              <CatalogListbox
                :model-value="sort"
                label="並び順"
                accessible-name="並び替え"
                :options="sortOptions"
                @update:model-value="setSort($event as CatalogDeckSort)"
              />
            </div>
          </slot>
        </div>
        <CategoryNav
          v-if="!$slots.sidebar"
          v-model="selected"
          class="category-row-mobile"
          variant="row"
          :categories="categories"
          :total="allDecks.length"
          :labels="categoryLabels"
          :counts="categoryCounts"
        />
        <div v-if="filtered" class="active-filters">
          <span class="result-count">{{ decks.length }}件</span>
          <button
            v-if="query"
            type="button"
            class="filter-chip"
            :aria-label="`「${query}」を解除`"
            @click="query = ''"
          >
            <span>「{{ query }}」</span
            ><svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 6 12 12M6 18 18 6" />
            </svg>
          </button>
          <button
            v-if="selected"
            type="button"
            class="filter-chip"
            :aria-label="`${categoryLabel(selected)}を解除`"
            @click="selected = ''"
          >
            <span>{{ categoryLabel(selected) }}</span
            ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
          </button>
          <button
            v-if="tag"
            type="button"
            class="filter-chip"
            :aria-label="`${tag}を解除`"
            @click="tag = ''"
          >
            <span>{{ tag }}</span
            ><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
          </button>
          <button type="button" class="link-button" @click="clearFilters">条件をクリア</button>
        </div>
        <div class="category-groups" aria-live="polite">
          <section
            v-for="group in groups"
            :key="group.id"
            class="deck-group"
            :aria-label="group.parent ? `${group.parent} / ${group.label}` : group.label"
          >
            <div class="section-heading">
              <slot
                name="category-heading"
                :id="group.id"
                :label="group.label"
                :decks="group.decks"
              >
                <h2>
                  <small v-if="group.parent">{{ group.parent }} / </small>{{ group.label }}
                </h2>
                <span>{{ group.decks.length }}</span>
              </slot>
            </div>
            <div class="deck-grid">
              <template v-for="deck in group.decks" :key="deck.id">
                <slot name="card" :deck="deck" :href="hrefFor(deck)">
                  <SlideCard :deck="deck" :href="hrefFor(deck)" />
                </slot>
              </template>
            </div>
          </section>
        </div>
        <template v-if="!decks.length">
          <slot name="empty" reason="filters">
            <div class="empty-library state-message">
              <p>条件に一致する資料がありません</p>
              <button type="button" class="button" @click="clearFilters">条件をクリア</button>
            </div>
          </slot>
        </template>
      </main>
    </div>
    <footer v-if="$slots.footer" class="library-footer"><slot name="footer" /></footer>
  </div>
</template>

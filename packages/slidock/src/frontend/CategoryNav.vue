<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import type { CatalogCategory } from '@slidock/slidock/client';
const props = withDefaults(
  defineProps<{
    categories: CatalogCategory[];
    total?: number;
    labels?: Record<string, string>;
    counts?: Record<string, number>;
    /** `row` is the compact layout: top-level chips plus a sheet with every category. */
    variant?: 'list' | 'row';
  }>(),
  { variant: 'list' },
);
const selected = defineModel<string>({ default: '' });
const sheet = ref<HTMLDialogElement>();
const opener = ref<HTMLButtonElement>();
const sheetTitle = `slidock-category-sheet-${useId()}`;
const label = (category: CatalogCategory) => props.labels?.[category.id] ?? category.name;
const indent = (category: CatalogCategory) => ({
  paddingLeft: `${12 + (category.path.length - 1) * 16}px`,
});
const topLevel = computed(() => props.categories.filter((category) => category.path.length <= 1));
function select(id: string): void {
  selected.value = id;
  sheet.value?.close();
}
function sheetClosed(): void {
  opener.value?.focus();
}
function backdropClick(event: MouseEvent): void {
  if (event.target === sheet.value) sheet.value?.close();
}
</script>
<template>
  <nav v-if="variant === 'list'" class="category-panel" aria-label="カテゴリ">
    <p class="category-heading">カテゴリ</p>
    <button type="button" :aria-pressed="selected === ''" @click="selected = ''">
      すべて <span v-if="total !== undefined" aria-hidden="true">{{ total }}</span>
    </button>
    <button
      v-for="category in categories"
      :key="category.id"
      type="button"
      :aria-pressed="selected === category.id"
      :style="indent(category)"
      @click="selected = category.id"
    >
      {{ label(category) }}
      <span v-if="counts?.[category.id] !== undefined" aria-hidden="true">{{
        counts[category.id]
      }}</span>
    </button>
  </nav>
  <nav v-else class="category-row" aria-label="カテゴリ">
    <div class="category-scroller">
      <button type="button" :aria-pressed="selected === ''" @click="selected = ''">
        すべて <span v-if="total !== undefined" aria-hidden="true">{{ total }}</span>
      </button>
      <button
        v-for="category in topLevel"
        :key="category.id"
        type="button"
        :aria-pressed="selected === category.id"
        @click="selected = category.id"
      >
        {{ label(category) }}
        <span v-if="counts?.[category.id] !== undefined" aria-hidden="true">{{
          counts[category.id]
        }}</span>
      </button>
    </div>
    <button
      ref="opener"
      type="button"
      class="category-all"
      aria-label="カテゴリ一覧"
      aria-haspopup="dialog"
      @click="sheet?.showModal()"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
    </button>
    <dialog
      ref="sheet"
      class="category-sheet"
      :aria-labelledby="sheetTitle"
      @close="sheetClosed"
      @click="backdropClick"
    >
      <div class="sheet-grab" aria-hidden="true"></div>
      <div class="sheet-header">
        <h2 :id="sheetTitle">カテゴリ</h2>
        <button type="button" class="sheet-close" aria-label="閉じる" @click="sheet?.close()">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6" /></svg>
        </button>
      </div>
      <div class="category-sheet-list">
        <button type="button" :aria-pressed="selected === ''" @click="select('')">
          すべて <span v-if="total !== undefined" aria-hidden="true">{{ total }}</span>
        </button>
        <button
          v-for="category in categories"
          :key="category.id"
          type="button"
          :aria-pressed="selected === category.id"
          :style="indent(category)"
          @click="select(category.id)"
        >
          {{ label(category) }}
          <span v-if="counts?.[category.id] !== undefined" aria-hidden="true">{{
            counts[category.id]
          }}</span>
        </button>
      </div>
    </dialog>
  </nav>
</template>

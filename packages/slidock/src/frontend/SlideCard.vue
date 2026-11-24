<script setup lang="ts">
import { ref, watch } from 'vue';
import type { VNode } from 'vue';
import type { CatalogDeck, JsonValue } from '@slidock/slidock/client';
const props = defineProps<{ deck: CatalogDeck; href?: string }>();
defineSlots<{
  preview?(props: { deck: CatalogDeck }): VNode[];
  default?(props: { deck: CatalogDeck }): VNode[];
}>();
const text = (value: JsonValue | undefined): string =>
  Array.isArray(value) ? value.join(' / ') : value == null ? '' : String(value);
const tagsOf = (value: JsonValue | undefined): string[] =>
  (Array.isArray(value) ? value : value == null ? [] : [value]).map(text).filter((tag) => tag.trim());
const dateText = (value: JsonValue | undefined): string => {
  const raw = text(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw.replaceAll('-', '/') : raw;
};
const broken = ref(false);
watch(
  () => props.deck.thumbnail.src,
  () => {
    broken.value = false;
  },
);
</script>
<template>
  <a class="deck-card" :href="href ?? deck.entry">
    <div class="deck-preview" :class="{ broken }">
      <slot name="preview" :deck="deck">
        <img
          v-if="!broken"
          :src="deck.thumbnail.src"
          :width="deck.thumbnail.width"
          :height="deck.thumbnail.height"
          :alt="`${deck.title} の1ページ目`"
          loading="lazy"
          @error="broken = true"
        />
        <svg
          v-else
          class="preview-missing"
          viewBox="0 0 24 24"
          role="img"
          aria-label="サムネイルを表示できません"
        >
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="m4 20 16-16" />
        </svg>
        <span class="page-count">{{ deck.pages }}ページ</span>
      </slot>
    </div>
    <div class="deck-info">
      <slot :deck="deck">
        <h3>{{ deck.title }}</h3>
        <p
          v-if="deck.frontmatter.subtitle || deck.frontmatter.description"
          class="deck-description"
        >
          {{ text(deck.frontmatter.subtitle || deck.frontmatter.description) }}
        </p>
        <div v-if="tagsOf(deck.frontmatter.tags).length" class="deck-tags">
          <span v-for="tag in tagsOf(deck.frontmatter.tags)" :key="tag">{{ tag }}</span>
        </div>
        <p v-if="deck.frontmatter.author || deck.frontmatter.date" class="deck-byline">
          <span v-if="deck.frontmatter.author">{{ text(deck.frontmatter.author) }}</span
          ><span v-if="deck.frontmatter.date">{{ dateText(deck.frontmatter.date) }}</span>
        </p>
      </slot>
    </div>
  </a>
</template>

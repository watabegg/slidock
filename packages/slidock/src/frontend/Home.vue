<script setup lang="ts">
import type { Catalog, CatalogDeck } from '@slidock/slidock/client';
import type { HubHomeOptions } from './home-options.js';
import type { VNode } from 'vue';
import SlidockHome from './SlidockHome.vue';
defineProps<{
  catalog: Catalog | null;
  home?: HubHomeOptions;
  homeHref?: string;
  homeLabel?: string;
  deckHref?: (deck: CatalogDeck) => string;
  pending?: boolean;
  error?: unknown;
}>();
const emit = defineEmits<{ retry: [] }>();
const slots = defineSlots<{
  empty?(props: { reason: 'catalog' | 'filters' }): VNode[];
}>();
</script>
<template>
  <SlidockHome
    :catalog="catalog"
    :pending="pending"
    :error="error"
    :title="home?.title ?? homeLabel ?? 'Slidock'"
    :logo="home?.logo ?? (homeLabel && homeLabel !== 'Slidock' ? false : undefined)"
    :home-href="homeHref"
    :category-labels="home?.categoryLabels"
    :deck-href="deckHref"
    @retry="emit('retry')"
  >
    <template v-if="home?.links?.length" #nav>
      <a v-for="link in home.links" :key="link.href" :href="link.href">{{ link.label }}</a>
    </template>
    <template v-if="home?.hero === true" #header>
      <section class="home-hero">
        <h1>{{ home?.title ?? homeLabel ?? 'Slidock' }}</h1>
        <p v-if="home?.description">{{ home.description }}</p>
      </section>
    </template>
    <template v-if="home?.footer" #footer>{{ home.footer }}</template>
    <template v-if="slots.empty" #empty="{ reason }">
      <slot name="empty" :reason="reason" />
    </template>
  </SlidockHome>
</template>

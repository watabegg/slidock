<script setup lang="ts">
import { SlidockHome, useCatalog } from '@slidock/slidock/frontend';
const { catalog, pending, error, reload } = useCatalog();
</script>
<template>
  <SlidockHome :catalog="catalog" :pending="pending" :error="error" @retry="reload">
    <template #nav>
      <a href="https://sli.dev">Slidev</a>
      <a href="https://github.com/watabegg/slidock">GitHub</a>
    </template>
  </SlidockHome>
</template>

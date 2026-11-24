<script setup lang="ts">
import { readSlideNavigation } from './slide-navigation-config.js';

const logo = new URL('./assets/slidock.svg', import.meta.url).href;
const navigation = readSlideNavigation();
</script>
<template>
  <template v-if="navigation">
    <a
      class="slide-library-home"
      v-bind="{ 'data-slidock-home-link': '' }"
      :href="navigation.href"
      :aria-label="navigation.label ?? 'ホームに戻る'"
      :title="navigation.label ?? 'ホームに戻る'"
    >
      <img :src="logo" width="20" height="20" alt="" />{{ navigation.label ?? 'ホーム' }}
    </a>
    <span class="slide-library-home-separator" aria-hidden="true"></span>
  </template>
</template>
<style scoped>
.slide-library-home {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px 0 4px;
  border-radius: 4px;
  color: inherit;
  font:
    700 12px/1 system-ui,
    'Noto Sans CJK JP',
    'Hiragino Sans',
    'Yu Gothic UI',
    sans-serif;
  text-decoration: none;
  white-space: nowrap;
  opacity: 0.75;
  align-self: center;
  transition: opacity 0.2s ease-in-out;
}
.slide-library-home:hover {
  opacity: 1;
  background: rgb(156 163 175 / 10%);
}
.slide-library-home:focus-visible {
  opacity: 1;
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
.slide-library-home img {
  width: 20px;
  height: 20px;
  flex: none;
}
.slide-library-home-separator {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  align-self: center;
  background: currentColor;
  opacity: 0.25;
}
@media (min-width: 768px) {
  .slide-library-home {
    height: 36px;
  }
}
@media print {
  .slide-library-home,
  .slide-library-home-separator {
    display: none !important;
  }
}
</style>

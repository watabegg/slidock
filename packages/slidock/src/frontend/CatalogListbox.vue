<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId } from 'vue';

const props = defineProps<{
  label: string;
  accessibleName: string;
  modelValue: string;
  options: { value: string; label: string; count?: number }[];
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const id = `slidock-listbox-${useId()}`;
const root = ref<HTMLElement>();
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const open = ref(false);
const active = ref(0);
let typed = '';
let typedAt = 0;

const selectedIndex = computed(() => props.options.findIndex((option) => option.value === props.modelValue));
const current = computed(() => props.options[selectedIndex.value]?.label ?? props.modelValue);
const optionId = (index: number) => `${id}-option-${index}`;

function onPointerDown(event: PointerEvent): void {
  if (root.value && !root.value.contains(event.target as Node)) close(false);
}

async function show(): Promise<void> {
  if (open.value) return;
  active.value = Math.max(0, selectedIndex.value);
  open.value = true;
  document.addEventListener('pointerdown', onPointerDown, true);
  await nextTick();
  list.value?.focus();
  scrollActive();
}

function close(returnFocus = true): void {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener('pointerdown', onPointerDown, true);
  if (returnFocus) button.value?.focus();
}

function choose(index: number): void {
  const option = props.options[index];
  if (option && option.value !== props.modelValue) emit('update:modelValue', option.value);
  close();
}

function scrollActive(): void {
  void nextTick(() => {
    list.value?.querySelector(`#${CSS.escape(optionId(active.value))}`)?.scrollIntoView({ block: 'nearest' });
  });
}

function move(index: number): void {
  const last = props.options.length - 1;
  active.value = Math.min(last, Math.max(0, index));
  scrollActive();
}

function onButtonKey(event: KeyboardEvent): void {
  if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    void show();
  }
}

function onListKey(event: KeyboardEvent): void {
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault();
      move(active.value + 1);
      return;
    case 'ArrowUp':
      event.preventDefault();
      move(active.value - 1);
      return;
    case 'Home':
      event.preventDefault();
      move(0);
      return;
    case 'End':
      event.preventDefault();
      move(props.options.length - 1);
      return;
    case 'Enter':
    case ' ':
      event.preventDefault();
      choose(active.value);
      return;
    case 'Escape':
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    case 'Tab':
      close(false);
      return;
  }
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const now = Date.now();
    typed = now - typedAt > 700 ? event.key : typed + event.key;
    typedAt = now;
    const query = typed.toLocaleLowerCase();
    const order = props.options.map((_, index) => (active.value + (typed.length === 1 ? 1 : 0) + index) % props.options.length);
    const match = order.find((index) => props.options[index]!.label.toLocaleLowerCase().startsWith(query));
    if (match !== undefined) move(match);
  }
}

onBeforeUnmount(() => document.removeEventListener('pointerdown', onPointerDown, true));
</script>
<template>
  <div ref="root" class="catalog-listbox" :class="{ open }">
    <button
      ref="button"
      type="button"
      class="field listbox-button"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="`${id}-list`"
      :aria-label="accessibleName"
      @click="open ? close() : show()"
      @keydown="onButtonKey"
    >
      <span class="field-key">{{ label }}</span>
      <span class="field-value">{{ current }}</span>
      <svg class="field-chevron" viewBox="0 0 24 24" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
    <ul
      v-show="open"
      :id="`${id}-list`"
      ref="list"
      class="listbox-popup"
      role="listbox"
      tabindex="-1"
      :aria-label="accessibleName"
      :aria-activedescendant="open ? optionId(active) : undefined"
      @keydown="onListKey"
    >
      <li
        v-for="(option, index) in options"
        :id="optionId(index)"
        :key="option.value"
        role="option"
        :aria-selected="option.value === modelValue"
        :class="{ active: index === active }"
        @pointermove="active = index"
        @click="choose(index)"
      >
        <svg
          v-if="option.value === modelValue"
          class="listbox-check"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path d="m5 12 4 4L19 6" />
        </svg>
        <span class="option-label">{{ option.label }}</span>
        <span v-if="option.count !== undefined" class="option-count">{{ option.count }}</span>
      </li>
    </ul>
  </div>
</template>

<template>
  <div class="empty-state">
    <div class="es-icon">
      <component :is="icon" :size="iconSize" />
    </div>
    <p class="es-title">{{ title }}</p>
    <p v-if="hint" class="es-hint">{{ hint }}</p>
    <div v-if="$slots.default" class="es-actions">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Component } from 'vue';

withDefaults(defineProps<{
  icon: Component;
  title: string;
  hint?: string;
  iconSize?: number;
}>(), {
  hint: '',
  iconSize: 22,
});
</script>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-8);
  padding: 48px 24px;
  min-height: 240px;
  text-align: center;
}

.es-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: 14px;
  background: rgba(var(--pc-primary-rgb), 0.1);
  color: var(--pc-primary);
}

.es-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--pc-text);
}

.es-hint {
  margin: 0;
  max-width: 32ch;
  font-size: 12px;
  line-height: 1.6;
  color: var(--pc-text-2);
  text-wrap: balance;
}

.es-actions {
  display: flex;
  align-items: center;
  gap: var(--sp-8);
  margin-top: var(--sp-2);
}
</style>

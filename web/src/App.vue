<template>
  <n-config-provider :theme="studio.naiveTheme" :theme-overrides="studio.themeOverrides" :locale="zhCN" :date-locale="dateZhCN">
    <n-message-provider>
      <n-dialog-provider>
        <AppShell />
      </n-dialog-provider>
    </n-message-provider>
  </n-config-provider>
</template>

<script setup lang="ts">
import { zhCN, dateZhCN } from 'naive-ui';
import { useStudioStore } from '@/stores/studio';
import AppShell from '@/components/AppShell.vue';

const studio = useStudioStore();
</script>

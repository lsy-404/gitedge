<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import AppIcon from "./AppIcon.vue";

defineProps<{ active: string }>();
const { t } = useI18n();
const navigationOpen = ref(false);
const items = [
  { key: "profile", label: "settingsProfile", icon: "person" },
  { key: "preferences", label: "settingsPreferences", icon: "gear" },
  { key: "notifications", label: "settingsNotifications", icon: "bell" },
  { key: "tokens", label: "patSettings", icon: "lock" },
  { key: "security", label: "settingsSecurity", icon: "shield" },
  { key: "credentials", label: "settingsCredentials", icon: "lock" },
  { key: "signing", label: "settingsSigning", icon: "checkCircle" },
  { key: "sessions", label: "settingsSessions", icon: "clock" },
  { key: "usage", label: "settingsUsage", icon: "activity" },
  { key: "runners", label: "runnerDashboardTitle", icon: "activity" },
  { key: "activity", label: "settingsActivity", icon: "clock" },
  { key: "data", label: "settingsData", icon: "download" },
  { key: "connections", label: "settingsConnections", icon: "link" },
] as const;
</script>

<template>
  <aside class="settings-sidebar" :class="{ 'runner-sidebar': active === 'runners' }">
    <h1>{{ t("settings") }}</h1>
    <button
      v-if="active === 'runners'"
      class="btn settings-toggle"
      type="button"
      aria-controls="account-settings-nav"
      :aria-expanded="navigationOpen"
      @click="navigationOpen = !navigationOpen"
    >
      {{ t("personalSettings") }}<AppIcon :name="navigationOpen ? 'close' : 'chevron'" />
    </button>
    <p class="settings-sidebar-label">{{ t("personalSettings") }}</p>
    <nav
      id="account-settings-nav"
      class="settings-nav"
      :class="{ collapsed: !navigationOpen }"
      :aria-label="t('settingsNavigation')"
      @click="navigationOpen = false"
    >
      <RouterLink
        v-for="item in items"
        :key="item.key"
        class="settings-nav-item"
        :to="{ path: '/settings/account', query: { section: item.key } }"
        :aria-current="active === item.key ? 'page' : undefined"
        ><AppIcon :name="item.icon" />{{ t(item.label) }}</RouterLink
      >
      <RouterLink
        class="settings-nav-item"
        to="/settings/agents"
        :aria-current="active === 'agents' ? 'page' : undefined"
        ><AppIcon name="agent" />{{ t("agents") }}</RouterLink
      >
    </nav>
  </aside>
</template>

<style scoped>
.settings-toggle {
  display: none;
}
@media (max-width: 760px) {
  .runner-sidebar {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: var(--space-2);
  }
  .runner-sidebar h1 {
    margin: 0;
  }
  .settings-toggle {
    display: inline-flex;
  }
  .runner-sidebar .settings-nav {
    grid-column: 1 / -1;
  }
  .runner-sidebar .settings-nav.collapsed {
    display: none;
  }
}
</style>

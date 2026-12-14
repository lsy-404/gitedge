<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import NoticeBar from "../components/NoticeBar.vue";
import { REAUTH_CHANNEL, type ReauthResult } from "../lib/reauth";
import "../styles/auth.css";

const { t } = useI18n();
const route = useRoute();
const confirmed = ref(false);

onMounted(() => {
  confirmed.value = route.query.reauth === "confirmed";
  const result: ReauthResult = confirmed.value
    ? { status: "confirmed" }
    : { status: "failed", error: String(route.query.error || "") };
  const channel = new BroadcastChannel(REAUTH_CHANNEL);
  channel.postMessage(result);
  channel.close();
  window.close();
});
</script>

<template>
  <section class="auth-page">
    <div class="auth-card" aria-live="polite">
      <NoticeBar :intent="confirmed ? 'success' : 'error'">{{
        confirmed ? t("reauthPopupDone") : t("reauthSsoFailed")
      }}</NoticeBar>
    </div>
  </section>
</template>

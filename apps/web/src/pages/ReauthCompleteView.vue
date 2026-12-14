<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";
import NoticeBar from "../components/NoticeBar.vue";
import { REAUTH_CHANNEL, type ReauthResult } from "../lib/reauth";
import "../styles/auth.css";

const { t } = useI18n();
const route = useRoute();
const succeeded = ref(false);

function result(): ReauthResult {
  const { reauth, request, ticket, error } = route.query;
  if (reauth === "confirmed") return { status: "confirmed" };
  if (typeof request === "string" && typeof ticket === "string")
    return { status: "verified", request, ticket };
  return { status: "failed", error: String(error || "") };
}

onMounted(() => {
  const outcome = result();
  succeeded.value = outcome.status !== "failed";
  const channel = new BroadcastChannel(REAUTH_CHANNEL);
  channel.postMessage(outcome);
  channel.close();
  window.close();
});
</script>

<template>
  <section class="auth-page">
    <div class="auth-card" aria-live="polite">
      <NoticeBar :intent="succeeded ? 'success' : 'error'">{{
        succeeded ? t("reauthPopupDone") : t("reauthSsoFailed")
      }}</NoticeBar>
    </div>
  </section>
</template>

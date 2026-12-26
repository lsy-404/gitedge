<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import {
  SigningIosDistributionModeSchema,
  type SigningIosDistribution,
  type SigningIosDistributionMode,
  type SigningRequest,
} from "../../../../packages/contracts/src/signing";
import { api, errorMessage } from "../lib/api";
import NoticeBar from "./NoticeBar.vue";
import SelectField from "./SelectField.vue";
import StatusState from "./StatusState.vue";

const props = defineProps<{ request: SigningRequest; fileUrl: string }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const error = ref("");
const distribution = ref<SigningIosDistribution | null>(null);
const distributionMode = ref<SigningIosDistributionMode>("testflight-internal");
const copiedCommand = ref("");
const distributionModes = SigningIosDistributionModeSchema.options;
const distributionLabels = computed<Record<SigningIosDistributionMode, string>>(() => ({
  development: t("iosDistributionMode_development"),
  "ad-hoc": t("iosDistributionMode_ad-hoc"),
  "testflight-internal": t("iosDistributionMode_testflight-internal"),
  "testflight-external": t("iosDistributionMode_testflight-external"),
  "app-store": t("iosDistributionMode_app-store"),
}));
const distributionHints = computed<Record<SigningIosDistributionMode, string>>(() => ({
  development: t("iosDistributionHint_development"),
  "ad-hoc": t("iosDistributionHint_ad-hoc"),
  "testflight-internal": t("iosDistributionHint_testflight-internal"),
  "testflight-external": t("iosDistributionHint_testflight-external"),
  "app-store": t("iosDistributionHint_app-store"),
}));
const configName = computed(() => `gitedge-ios-${props.request.id}-${distributionMode.value}.json`);
const distributionCommand = computed(() => {
  const archive = distributionMode.value === "development" ? "" : " ORIGINAL.xcarchive";
  const upload = distributionMode.value.startsWith("testflight-") ? " --upload" : "";
  return `bash gitedge-ios.sh ${configName.value} APP.ipa${archive}${upload}`;
});

async function load(): Promise<void> {
  error.value = "";
  try {
    distribution.value = await api.signingIosDistribution(
      props.request.id,
      props.request.repositoryId
    );
  } catch (cause) {
    error.value = errorMessage(cause, t);
  }
}

function downloadDistribution(): void {
  if (!distribution.value) return;
  const blob = new Blob(
    [JSON.stringify({ ...distribution.value, mode: distributionMode.value }, null, 2) + "\n"],
    { type: "application/json" }
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = configName.value;
  link.click();
  URL.revokeObjectURL(url);
}

async function copyCommand(): Promise<void> {
  try {
    const command = distributionCommand.value;
    await navigator.clipboard.writeText(command);
    copiedCommand.value = command;
  } catch {
    error.value = t("copyFailed");
  }
}

onMounted(load);
</script>

<template>
  <section class="box distribution-panel" :aria-label="t('iosDistribution')">
    <div class="box-header">
      <strong>{{ t("iosDistribution") }}</strong>
      <FluentButton
        type="button"
        class="box-header-end"
        tone="subtle"
        size="small"
        @click="emit('close')"
        >{{ t("close") }}</FluentButton
      >
    </div>
    <StatusState v-if="!distribution" :loading="!error" :error="error" @retry="load" />
    <NoticeBar v-else-if="error" intent="error">{{ error }}</NoticeBar>
    <div v-if="distribution" class="distribution-content">
      <div class="row-meta">
        <span>Bundle ID · {{ distribution.bundleId }}</span
        ><span>{{ t("codeSigningVersion", { version: distribution.version }) }}</span
        ><span>{{ t("signingAppleTeamId") }} · {{ distribution.teamId }}</span>
      </div>
      <SelectField v-model="distributionMode" :label="t('iosDistributionMode')">
        <option v-for="mode in distributionModes" :key="mode" :value="mode">
          {{ distributionLabels[mode] }}
        </option>
      </SelectField>
      <p>{{ distributionHints[distributionMode] }}</p>
      <div class="settings-actions">
        <FluentButton type="button" @click="downloadDistribution">{{
          t("iosDistributionConfig")
        }}</FluentButton
        ><a class="btn" :href="fileUrl" download>{{ t("iosDistributionIpa") }}</a
        ><a class="btn" href="/gitedge-ios.sh" download>{{ t("iosDistributionTool") }}</a>
      </div>
      <p>{{ t("iosDistributionCommandHint") }}</p>
      <div class="distribution-command">
        <code>{{ distributionCommand }}</code
        ><FluentButton type="button" size="small" @click="copyCommand">{{
          copiedCommand === distributionCommand
            ? t("settingsCopied")
            : t("iosDistributionCopyCommand")
        }}</FluentButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
.distribution-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-3);
  padding: var(--space-4);
  overflow-wrap: anywhere;
}
.distribution-content p,
.row-meta {
  margin: 0;
}
.distribution-command {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
}
.distribution-command code {
  flex: 1 1 20rem;
  min-width: 0;
  overflow-wrap: anywhere;
}
.settings-actions > * {
  max-width: 100%;
  white-space: normal;
}
</style>

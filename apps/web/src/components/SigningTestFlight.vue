<script setup lang="ts">
import { computed, onMounted, ref, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import type { SigningRequest, SigningTestFlight } from "../../../../packages/contracts/src/signing";
import { ApiError, api } from "../lib/api";
import { testFlightError as flightError } from "../lib/testFlightErrors";
import { useReauthRetry } from "../lib/reauth";
import AppIcon from "./AppIcon.vue";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import SigningTesters from "./SigningTesters.vue";
import StatusState from "./StatusState.vue";

const props = defineProps<{ request: SigningRequest }>();
const emit = defineEmits<{ close: []; locked: [value: boolean] }>();
const { t, d } = useI18n();
const reauth = useReauthRetry();
const manage = ref(false);
const testersLocked = ref(false);
const testFlight = ref<SigningTestFlight | null>(null);
const testFlightBusy = ref("");
const testFlightError = ref("");
const locked = computed(
  () => !!testFlightBusy.value || !!reauth.pending.value || testersLocked.value
);
watchEffect(() => emit("locked", locked.value));

const reviewLabels = {
  contact: "testFlightReview_contact",
  account: "testFlightReview_account",
  details: "testFlightReview_details",
  notes: "testFlightReview_notes",
};

const flightStateKeys: Record<string, string> = {
  PROCESSING: "testFlightState_PROCESSING",
  VALID: "testFlightState_VALID",
  FAILED: "testFlightState_FAILED",
  INVALID: "testFlightState_INVALID",
  PROCESSING_EXCEPTION: "testFlightState_PROCESSING_EXCEPTION",
  MISSING_EXPORT_COMPLIANCE: "testFlightState_MISSING_EXPORT_COMPLIANCE",
  IN_EXPORT_COMPLIANCE_REVIEW: "testFlightState_IN_EXPORT_COMPLIANCE_REVIEW",
  READY_FOR_BETA_TESTING: "testFlightState_READY_FOR_BETA_TESTING",
  IN_BETA_TESTING: "testFlightState_IN_BETA_TESTING",
  EXPIRED: "testFlightState_EXPIRED",
  READY_FOR_BETA_SUBMISSION: "testFlightState_READY_FOR_BETA_SUBMISSION",
  WAITING_FOR_BETA_REVIEW: "testFlightState_WAITING_FOR_BETA_REVIEW",
  IN_BETA_REVIEW: "testFlightState_IN_BETA_REVIEW",
  BETA_REJECTED: "testFlightState_BETA_REJECTED",
  BETA_APPROVED: "testFlightState_BETA_APPROVED",
  NOT_APPLICABLE: "testFlightState_NOT_APPLICABLE",
};

function flightState(state: string | null): string {
  if (!state) return t("testFlightUnknown");
  const key = flightStateKeys[state];
  return key ? t(key) : state;
}

async function load(): Promise<void> {
  if (locked.value) return;
  const { repositoryId, profile, id } = props.request;
  testFlightBusy.value = id;
  testFlightError.value = "";
  try {
    testFlight.value = await api.signingTestFlight(repositoryId, profile);
  } catch (cause) {
    testFlight.value = null;
    testFlightError.value = flightError(cause, t);
  } finally {
    testFlightBusy.value = "";
  }
}

async function checkReview(buildId: string): Promise<void> {
  const build = testFlight.value?.builds.find((item) => item.id === buildId);
  if (
    locked.value ||
    !build?.externalGroup?.assigned ||
    build.externalState !== "READY_FOR_BETA_SUBMISSION"
  )
    return;
  testFlightBusy.value = buildId;
  testFlightError.value = "";
  const { repositoryId, profile } = props.request;
  try {
    testFlight.value = await api.signingTestFlight(repositoryId, profile, undefined, buildId);
  } catch (cause) {
    testFlightError.value = flightError(cause, t);
  } finally {
    testFlightBusy.value = "";
  }
}

async function removeAssignment(
  appId: string,
  buildId: string,
  groupId: string | null
): Promise<void> {
  const current = testFlight.value;
  const build = current?.builds.find((item) => item.id === buildId);
  if (
    locked.value ||
    current?.appId !== appId ||
    (groupId === null
      ? !build?.canRemoveInternal
      : !build?.externalAssignments?.some((group) => group.id === groupId))
  )
    return;
  testFlightBusy.value = buildId;
  testFlightError.value = "";
  const { repositoryId, profile } = props.request;
  try {
    testFlight.value = await api.signingTestFlight(repositoryId, profile, {
      appId,
      buildId,
      ...(groupId === null ? { removeInternal: true } : { removeExternalGroupId: groupId }),
    });
  } catch (cause) {
    if (reauth.intercept(cause, () => removeAssignment(appId, buildId, groupId))) return;
    if (cause instanceof ApiError && cause.code === "testflight_removal_unconfirmed") {
      testFlight.value = null;
      testFlightError.value = t("testFlightRemovalUnconfirmed");
      return;
    }
    testFlightError.value = flightError(cause, t);
  } finally {
    testFlightBusy.value = "";
  }
}

function confirmRemoveExternal(appId: string, buildId: string, groupId: string): void {
  const current = testFlight.value;
  const build = current?.builds.find((item) => item.id === buildId);
  const group = build?.externalAssignments?.find((item) => item.id === groupId);
  if (!current || current.appId !== appId || !build || !group || locked.value) return;
  if (
    window.confirm(
      t("testFlightConfirmRemoveExternal", {
        bundle: current.bundleId,
        version: build.version,
        build: build.build,
        group: group.name,
      })
    )
  )
    void removeAssignment(appId, buildId, groupId);
}

function confirmRemoveInternal(appId: string, buildId: string): void {
  const current = testFlight.value;
  const build = current?.builds.find((item) => item.id === buildId);
  if (!current || current.appId !== appId || !build?.canRemoveInternal || locked.value) return;
  if (
    window.confirm(
      t("testFlightConfirmRemoveInternal", {
        bundle: current.bundleId,
        version: build.version,
        build: build.build,
      })
    )
  )
    void removeAssignment(appId, buildId, null);
}

async function prepareTestFlight(
  appId: string,
  buildId: string,
  notifyMembers?: true,
  externalGroupId?: string
): Promise<void> {
  const current = testFlight.value;
  const selected = current?.builds.find((build) => build.id === buildId);
  if (
    locked.value ||
    current?.appId !== appId ||
    !selected ||
    (externalGroupId
      ? selected.externalGroup?.id !== externalGroupId || selected.externalGroup.assigned
      : !selected.canPrepare)
  )
    return;
  testFlightBusy.value = buildId;
  testFlightError.value = "";
  const { repositoryId, profile } = props.request;
  try {
    testFlight.value = await api.signingTestFlight(repositoryId, profile, {
      appId,
      buildId,
      notifyMembers,
      externalGroupId,
    });
  } catch (cause) {
    if (
      reauth.intercept(cause, () =>
        prepareTestFlight(appId, buildId, notifyMembers, externalGroupId)
      )
    )
      return;
    if (
      !notifyMembers &&
      cause instanceof ApiError &&
      cause.code === "testflight_confirm_distribution"
    ) {
      testFlightBusy.value = "";
      if (
        window.confirm(
          t(
            externalGroupId
              ? "testFlightConfirmExternalDistribution"
              : "testFlightConfirmDistribution",
            {
              bundle: current.bundleId,
              version: selected.version,
              build: selected.build,
              group: selected.externalGroup?.name,
            }
          )
        )
      ) {
        await prepareTestFlight(appId, buildId, true, externalGroupId);
      }
      return;
    }
    testFlightError.value = flightError(cause, t);
  } finally {
    testFlightBusy.value = "";
  }
}

onMounted(load);
</script>

<template>
  <section class="box distribution-panel" :aria-label="t('testFlightOpen')">
    <div class="box-header">
      <strong>TestFlight</strong>
      <div class="settings-actions box-header-end">
        <FluentButton
          type="button"
          size="small"
          tone="subtle"
          :disabled="locked"
          :busy="testFlightBusy === request.id"
          @click="load"
          >{{ t("refresh") }}</FluentButton
        >
        <FluentButton
          type="button"
          size="small"
          tone="subtle"
          :disabled="locked"
          @click="emit('close')"
          >{{ t("close") }}</FluentButton
        >
      </div>
    </div>
    <StatusState v-if="!testFlight && !testFlightError" :loading="true" />
    <div v-else class="distribution-content">
      <NoticeBar v-if="testFlightError" intent="error">{{ testFlightError }}</NoticeBar>
      <template v-if="reauth.pending.value">
        <ReauthPrompt @confirmed="reauth.confirmed" />
        <FluentButton type="button" @click="reauth.pending.value = null">{{
          t("cancel")
        }}</FluentButton>
      </template>
      <template v-if="testFlight">
        <FluentButton
          type="button"
          :disabled="locked"
          :aria-expanded="manage"
          @click="manage = !manage"
          >{{ t("testFlightManageTesters") }}</FluentButton
        >
        <SigningTesters
          v-if="manage"
          :repository-id="request.repositoryId"
          :profile="request.profile"
          @locked="testersLocked = $event"
        />
        <p class="row-meta">{{ t("testFlightLatest") }}</p>
        <div class="flight-app">
          <strong>{{ testFlight.bundleId }}</strong>
          <a
            :href="`https://appstoreconnect.apple.com/apps/${encodeURIComponent(testFlight.appId)}/testflight/ios`"
            target="_blank"
            rel="noopener noreferrer"
            >{{ t("testFlightApple") }} <AppIcon name="external" :size="14"
          /></a>
        </div>
        <p v-if="!testFlight.builds.length">{{ t("testFlightEmpty") }}</p>
        <div v-for="build in testFlight.builds" :key="build.id" class="flight-build">
          <strong class="flight-full">{{
            t("testFlightVersionBuild", { version: build.version, build: build.build })
          }}</strong>
          <div>
            {{ t("testFlightProcessing", { state: flightState(build.processingState) }) }}
          </div>
          <div>
            {{
              t("testFlightInternalState", {
                state: flightState(build.internalState),
              })
            }}
          </div>
          <div v-if="!build.internalOnly && build.externalState">
            {{ t("testFlightExternalState", { state: flightState(build.externalState) }) }}
          </div>
          <div>
            {{ build.internalOnly ? t("testFlightInternalOnly") : t("testFlightNotInternalOnly") }}
          </div>
          <div>
            {{
              build.expired
                ? t("testFlightExpired")
                : build.expirationDate
                  ? t("testFlightExpires", { date: d(Date.parse(build.expirationDate), "long") })
                  : t("testFlightNoExpiration")
            }}
          </div>
          <div>
            {{
              t("testFlightGroups", {
                groups: build.groups.join(", ") || t("testFlightNoGroups"),
              })
            }}
          </div>
          <FluentButton
            v-if="build.canRemoveInternal"
            type="button"
            size="small"
            :busy="testFlightBusy === build.id"
            :disabled="locked"
            @click="confirmRemoveInternal(testFlight.appId, build.id)"
            >{{ t("testFlightRemoveInternalBuild") }}</FluentButton
          >
          <div v-for="group in build.externalAssignments" :key="group.id" class="flight-full">
            <span>{{ t("testFlightExternalGroupAssigned", { group: group.name }) }}</span>
            <FluentButton
              type="button"
              size="small"
              :busy="testFlightBusy === build.id"
              :disabled="locked"
              @click="confirmRemoveExternal(testFlight.appId, build.id, group.id)"
              >{{ t("testFlightRemoveExternalBuild") }}</FluentButton
            >
          </div>
          <template v-if="build.externalGroup">
            <div
              v-if="
                build.externalGroup.assigned &&
                !build.externalAssignments?.some((group) => group.id === build.externalGroup?.id)
              "
            >
              {{ t("testFlightExternalGroupAssigned", { group: build.externalGroup.name }) }}
            </div>
            <template v-if="!build.externalGroup.assigned">
              <p class="flight-full">
                {{ t("testFlightExternalPrepareHint", { group: build.externalGroup.name }) }}
              </p>
              <FluentButton
                type="button"
                :busy="testFlightBusy === build.id"
                :disabled="locked"
                @click="
                  prepareTestFlight(testFlight.appId, build.id, undefined, build.externalGroup.id)
                "
                >{{ t("testFlightExternalPrepare") }}</FluentButton
              >
            </template>
            <template
              v-if="
                build.externalGroup.assigned && build.externalState === 'READY_FOR_BETA_SUBMISSION'
              "
            >
              <p class="flight-full">{{ t("testFlightExternalSubmitHint") }}</p>
              <FluentButton
                type="button"
                :busy="testFlightBusy === build.id"
                :disabled="locked"
                @click="checkReview(build.id)"
                >{{ t("testFlightCheckReview") }}</FluentButton
              >
              <div v-if="build.externalGroup.review" class="flight-full">
                <div v-for="(label, item) in reviewLabels" :key="item">
                  {{ t(label) }} ·
                  {{
                    t(
                      item === "account"
                        ? build.externalGroup.review[item]
                          ? "testFlightReviewAccountPresent"
                          : "testFlightReviewAccountNotConfirmed"
                        : build.externalGroup.review[item]
                          ? "testFlightReviewConfigured"
                          : "testFlightReviewMissing"
                    )
                  }}
                </div>
                <div>
                  {{ t("testFlightAutoNotify") }} ·
                  {{
                    t(
                      build.externalGroup.autoNotify == null
                        ? "testFlightAutoNotifyUnknown"
                        : build.externalGroup.autoNotify
                          ? "testFlightAutoNotifyOn"
                          : "testFlightAutoNotifyOff"
                    )
                  }}
                </div>
              </div>
            </template>
          </template>
          <template v-if="build.canPrepare"
            ><p class="flight-full">{{ t("testFlightPrepareHint") }}</p>
            <FluentButton
              type="button"
              :busy="testFlightBusy === build.id"
              :disabled="locked"
              @click="prepareTestFlight(testFlight.appId, build.id)"
              >{{ t("testFlightPrepare") }}</FluentButton
            ></template
          >
        </div>
      </template>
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
.distribution-content p {
  margin: 0;
}
.flight-app,
.flight-app a,
.box-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.flight-app {
  justify-content: space-between;
}
.flight-build {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  justify-items: start;
  gap: var(--space-2) var(--space-4);
  border-top: 1px solid var(--border-muted);
  padding-top: var(--space-3);
}
.flight-full {
  grid-column: 1 / -1;
}
</style>

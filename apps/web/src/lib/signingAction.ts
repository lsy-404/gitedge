import { ref } from "vue";
import { ApiError, errorMessage } from "./api";
import type { Translate } from "./api";
import { useReauthRetry } from "./reauth";

const SIGNING_ERROR_KEYS: Record<string, string> = {
  signing_application_source_not_trusted: "signingErrorSourceNotTrusted",
  signing_profile_name_taken: "signingErrorProfileNameTaken",
  signing_apple_team_unconfigured: "signingErrorAppleTeamUnconfigured",
  signing_profile_team_mismatch: "signingErrorProfileTeamMismatch",
  signing_profile_credentials_missing: "signingErrorProfileCredentialsMissing",
  signing_bundle_prefix_unconfigured: "signingErrorBundlePrefixUnconfigured",
  signing_team_credentials_missing: "signingErrorTeamCredentialsMissing",
  signing_application_limit: "signingErrorApplicationLimit",
  signing_application_bundle_taken: "signingErrorBundleTaken",
  signing_application_not_pending: "signingErrorNotPending",
  signing_application_not_current: "signingErrorNotCurrent",
};

export function signingErrorMessage(cause: unknown, t: Translate): string {
  const key = cause instanceof ApiError && cause.code ? SIGNING_ERROR_KEYS[cause.code] : undefined;
  return key ? t(key) : errorMessage(cause, t);
}

/** Runs one mutation at a time and replays it after a recent sign-in is confirmed. */
export function useSigningAction(t: Translate) {
  const reauth = useReauthRetry();
  const busy = ref<string | null>(null);
  const error = ref("");

  async function run(key: string, action: () => Promise<void>): Promise<void> {
    if (busy.value) return;
    const operation = async () => {
      busy.value = key;
      error.value = "";
      try {
        await action();
      } catch (cause) {
        if (reauth.intercept(cause, operation)) return;
        error.value = signingErrorMessage(cause, t);
      } finally {
        busy.value = null;
      }
    };
    await operation();
  }

  return { reauth, busy, error, run };
}

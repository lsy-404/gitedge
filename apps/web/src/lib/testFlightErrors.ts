import { ApiError, errorMessage } from "./api";

const keys: Record<string, string> = {
  apple_connect_missing: "testFlightErrorMissing",
  apple_connect_unauthorized: "testFlightErrorUnauthorized",
  apple_connect_unavailable: "testFlightErrorUnavailable",
  apple_connect_rejected: "testFlightErrorRejected",
  apple_connect_response_invalid: "testFlightErrorInvalid",
  testflight_app_missing: "testFlightErrorAppMissing",
  testflight_build_unavailable: "testFlightErrorBuildUnavailable",
  testflight_group_unavailable: "testFlightErrorGroupUnavailable",
  testflight_tester_missing: "testFlightTesterMissing",
  testflight_already_member: "testFlightAlreadyMember",
  testflight_not_eligible: "testFlightNotEligible",
  testflight_code_invalid: "testFlightCodeInvalid",
  testflight_busy: "testFlightBusy",
  testflight_code_limit: "testFlightCodeLimit",
  testflight_not_invitable: "testFlightNotInvitable",
  testflight_pending: "testFlightPending",
};

export function testFlightError(cause: unknown, t: (key: string) => string): string {
  const key = cause instanceof ApiError && cause.code ? keys[cause.code] : undefined;
  return key ? t(key) : errorMessage(cause, t);
}

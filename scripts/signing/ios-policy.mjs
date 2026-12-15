import { createHash, X509Certificate } from "node:crypto";

const iosFailurePhases = new Set([
  "input",
  "source",
  "archive_metadata",
  "profile",
  "profile_cms",
  "profile_signer",
  "profile_trust",
  "identity",
  "export",
  "signature_verification",
]);
const iosFailureCodes = new Set([
  "macos_host_required",
  "output_not_empty",
  "input_digest",
  "archive_layout",
  "ipa_layout",
  "archive_validation",
  "archive_too_large",
  "source_binding",
  "archive_app_path",
  "nested_bundle",
  "extension_bundle",
  "extension_profile_missing",
  "apple_profile_missing",
  "apple_credentials_missing",
  "apple_connect_key_invalid",
  "apple_connect_response_invalid",
  "apple_connect_unauthorized",
  "apple_connect_unavailable",
  "apple_connect_rejected",
  "apple_certificate_not_found",
  "apple_certificate_rejected",
  "apple_devices_missing",
  "apple_devices_rejected",
  "apple_bundle_rejected",
  "apple_bundle_platform_mismatch",
  "apple_capability_rejected",
  "apple_capabilities_rejected",
  "apple_profile_rejected",
  "archive_metadata",
  "archive_executable",
  "archive_architecture",
  "archive_platform",
  "profile_signer",
  "signature_entitlements",
  "profile_certificate",
  "profile_invalid",
  "profile_team",
  "profile_uuid",
  "profile_expired",
  "profile_not_development",
  "profile_devices",
  "profile_app_prefix",
  "profile_bundle",
  "certificate_identity",
  "certificate_expired",
  "development_identity_unavailable",
  "native_command",
  "native_timeout",
  "python_runtime",
  "export_output",
  "output_archive",
  "export_bundle",
  "signature_bundle",
  "signature_verification",
  "signature_identity",
  "signature_profile",
  "remote_signing",
]);

export function iosFailureCode(phase, code) {
  if (!iosFailurePhases.has(phase)) return "ios_sign_failed";
  const reason = iosFailureCodes.has(code) ? code : "failed";
  const value = `ios_${phase}_${reason}`;
  return value.length <= 64 ? value : "ios_sign_failed";
}

export function iosDiagnostic(message) {
  const match = /^iOS signing operation failed: (ios_[a-z_]{1,60})$/.exec(message);
  if (!match) return undefined;
  const value = match[1];
  if (value === "ios_sign_failed") return value;
  for (const phase of iosFailurePhases) {
    const prefix = `ios_${phase}_`;
    if (value.startsWith(prefix) && value === iosFailureCode(phase, value.slice(prefix.length)))
      return value;
  }
  return undefined;
}

export function validateIosProfile(
  profile,
  { teamId, bundleId, certificateSha1, now = Date.now() }
) {
  if (!profile || typeof profile !== "object" || Array.isArray(profile))
    throw new Error("profile_invalid");
  if (profile.TeamIdentifier?.length !== 1 || profile.TeamIdentifier[0] !== teamId)
    throw new Error("profile_team");
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      profile.UUID ?? ""
    )
  )
    throw new Error("profile_uuid");
  const expiration = Date.parse(profile.ExpirationDate);
  if (!Number.isFinite(expiration) || expiration <= now) throw new Error("profile_expired");
  if (profile.ProvisionsAllDevices === true || profile.Entitlements?.["get-task-allow"] !== true)
    throw new Error("profile_not_development");
  if (
    !Array.isArray(profile.ProvisionedDevices) ||
    profile.ProvisionedDevices.length < 1 ||
    profile.ProvisionedDevices.some((device) => !isRegisteredDeviceId(device))
  )
    throw new Error("profile_devices");
  if (
    !Array.isArray(profile.ApplicationIdentifierPrefix) ||
    profile.ApplicationIdentifierPrefix.length < 1 ||
    profile.ApplicationIdentifierPrefix.some(
      (prefix) => typeof prefix !== "string" || !/^[A-Z0-9]{10}$/.test(prefix)
    )
  )
    throw new Error("profile_app_prefix");
  const appIdentifier = profile.Entitlements?.["application-identifier"];
  if (
    !profile.ApplicationIdentifierPrefix.some((prefix) =>
      matchesPattern(appIdentifier, `${prefix}.${bundleId}`)
    )
  )
    throw new Error("profile_bundle");
  if (!Array.isArray(profile.DeveloperCertificates) || profile.DeveloperCertificates.length !== 1)
    throw new Error("profile_certificate");
  const certificate = profile.DeveloperCertificates[0];
  const certificateBytes = Buffer.isBuffer(certificate)
    ? certificate
    : typeof certificate === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(certificate)
      ? Buffer.from(certificate, "base64")
      : null;
  if (
    !certificateBytes?.length ||
    createHash("sha1").update(certificateBytes).digest("hex").toUpperCase() !==
      certificateSha1.toUpperCase()
  )
    throw new Error("profile_certificate");
  const signer = new X509Certificate(certificateBytes);
  if (!signer.subject.includes(`OU=${teamId}`) || !signer.subject.includes("CN=Apple Development:"))
    throw new Error("certificate_identity");
  const certExpiration = Date.parse(signer.validTo);
  if (!Number.isFinite(certExpiration) || certExpiration <= now)
    throw new Error("certificate_expired");
  return {
    uuid: profile.UUID,
    expiration: new Date(expiration).toISOString(),
    certificateExpiration: new Date(certExpiration).toISOString(),
    deviceCount: profile.ProvisionedDevices.length,
  };
}

export function isRegisteredDeviceId(device) {
  return (
    typeof device === "string" &&
    /^(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{8}-[A-Fa-f0-9]{16})$/.test(device)
  );
}

export function validateSignedEntitlements(entitlements, profile, { teamId, bundleId }) {
  const authorized = profile?.Entitlements;
  if (
    !entitlements ||
    typeof entitlements !== "object" ||
    Array.isArray(entitlements) ||
    !authorized ||
    typeof authorized !== "object" ||
    entitlements["com.apple.developer.team-identifier"] !== teamId ||
    entitlements["application-identifier"] !==
      `${profile.ApplicationIdentifierPrefix?.[0]}.${bundleId}` ||
    entitlements["get-task-allow"] !== true ||
    !isSubset(authorized, entitlements)
  )
    throw new Error("signature_entitlements");
  return true;
}

function isSubset(allowed, actual) {
  if (typeof actual === "string")
    return typeof allowed === "string" && matchesPattern(allowed, actual);
  if (typeof actual === "boolean" || typeof actual === "number") return actual === allowed;
  if (Array.isArray(actual))
    return (
      Array.isArray(allowed) &&
      actual.every((item) => allowed.some((value) => isSubset(value, item)))
    );
  if (
    actual &&
    typeof actual === "object" &&
    allowed &&
    typeof allowed === "object" &&
    !Array.isArray(allowed)
  ) {
    return Object.entries(actual).every(
      ([key, value]) => Object.hasOwn(allowed, key) && isSubset(allowed[key], value)
    );
  }
  return false;
}

function matchesPattern(pattern, value) {
  if (typeof pattern !== "string" || typeof value !== "string") return false;
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`).test(value);
}

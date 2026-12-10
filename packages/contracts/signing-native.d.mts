import type { z } from "zod";

export declare const sha256: z.ZodType<string>;
export declare const archiveDigest: z.ZodType<string>;
export declare const commitSha: z.ZodType<string>;
export declare const executableName: z.ZodType<string>;
export declare const bundleName: z.ZodType<string>;
export declare const stageSchema: z.ZodType<"sign" | "finalize" | "dmg_sign" | "dmg_finalize">;
export declare const sourceMetadataSchema: z.ZodType<unknown>;
export declare const macosManifestSchema: z.ZodType<unknown>;
export declare const notarizationCredentialsSchema: z.ZodType<{
  key_id: string;
  issuer_id: string;
  private_key: string;
}>;
export declare const credentialsSchema: z.ZodType<{
  certificate_p12: string;
  certificate_password: string;
  notarization: { key_id: string; issuer_id: string; private_key: string };
}>;
export type SigningFileReport = {
  path: "signed.tar.gz" | "product.zip" | "signed.dmg" | "product.dmg";
  size: number;
  sha256: string;
};
export type MacosVerification = {
  schema_version: 1;
  request_id: string;
  generation: number;
  stage: "sign" | "finalize" | "dmg_sign" | "dmg_finalize";
  input_digest: string;
  recipe_sha: string;
  policy_digest: string;
  team_id: string;
  bundle_id: string;
  version: string;
  architecture: "arm64" | "x64" | "universal";
  codesign_verified: true;
  timestamp_verified: true;
  asar_integrity_verified: boolean;
  notarization_id: string;
  notarization_status: "Submitted" | "Accepted";
  notary_archive_sha256: string;
  gatekeeper_verified: boolean;
  staple_verified: boolean;
  files: [SigningFileReport];
};
export declare const macosVerificationSchema: z.ZodType<MacosVerification>;
export declare const azureProfileSchema: z.ZodType<unknown>;
export declare const certificateChainSchema: z.ZodType<string[]>;
export declare const macosGrantSchema: z.ZodType<{ chain: string[] }>;
export declare const windowsGrantSchema: z.ZodType<{ tenant_id: string; client_id: string }>;
export declare const iosGrantSchema: z.ZodType<{
  chain: string[];
  provisioning_profile: string;
  extension_profiles?: Record<string, string>;
}>;
export declare const androidGrantSchema: z.ZodType<{ chain: string[] }>;
export declare const windowsCredentialsSchema: z.ZodType<{
  tenant_id: string;
  client_id: string;
  client_secret: string;
}>;
export declare const signedFileName: z.ZodType<string>;
export declare const windowsRecipeSchema: z.ZodType<unknown>;
export declare const windowsManifestSchema: z.ZodType<unknown>;
export type WindowsVerification = {
  schema_version: 1;
  request_id: string;
  generation: number;
  stage: "windows_sign";
  input_digest: string;
  recipe_sha: string;
  policy_digest: string;
  bundle_id: string;
  version: string;
  architecture: "x64" | "arm64";
  subject: string;
  authenticode_verified: true;
  timestamp_verified: true;
  nested_signatures_verified: true;
  files: Array<{ path: string; size: number; sha256: string }>;
};
export declare const windowsVerificationSchema: z.ZodType<WindowsVerification>;
export declare const iosManifestSchema: z.ZodType<unknown>;
export declare const iosSourceMetadataSchema: z.ZodType<unknown>;
export declare const IOS_MAX_EXTENSION_BUNDLES: number;
export declare const iosAuthorizeInputSchema: z.ZodType<{
  operation: "ios_sign";
  bundles: string[];
}>;
export declare const iosCredentialsSchema: z.ZodType<{
  certificate_p12: string;
  certificate_password: string;
  provisioning_profile: string;
  extension_profiles?: Record<string, string>;
}>;
export declare const iosDevelopmentCredentialsSchema: z.ZodType<{
  certificate_p12: string;
  certificate_password: string;
}>;
export declare const provisioningProfileSchema: z.ZodType<string>;
export declare const iosProfilesUpdateSchema: z.ZodType<{
  provisioning_profile?: string;
  extension_profiles?: Record<string, string>;
}>;
export type IosVerification = {
  schema_version: 1;
  request_id: string;
  generation: number;
  stage: "ios_sign";
  input_digest: string;
  recipe_sha: string;
  policy_digest: string;
  source_sha: string;
  version: string;
  architecture: "arm64";
  team_id: string;
  bundle_id: string;
  codesign_verified: true;
  identity_class: "Apple Development";
  certificate_expiration: string;
  profile_uuid: string;
  profile_expiration: string;
  profile_type: "development";
  authorized_device_count: number;
  files: [{ path: "signed.ipa"; size: number; sha256: string }];
};
export declare const iosVerificationSchema: z.ZodType<IosVerification>;
export declare const androidPackageName: z.ZodType<string>;
export declare const androidManifestSchema: z.ZodType<unknown>;
export declare const androidSourceMetadataSchema: z.ZodType<unknown>;
export declare const androidCredentialsSchema: z.ZodType<{
  keystore_p12: string;
  store_password: string;
  key_alias: string;
  key_password: string;
}>;
export type AndroidVerification = {
  schema_version: 1;
  request_id: string;
  generation: number;
  stage: "android_sign";
  input_digest: string;
  recipe_sha: string;
  policy_digest: string;
  source_sha: string;
  version: string;
  version_code: number;
  package_name: string;
  certificate_sha256: string;
  v1_verified: boolean;
  v2_verified: true;
  v3_verified: true;
  files: [{ path: "signed.apk"; size: number; sha256: string }];
};
export declare const androidVerificationSchema: z.ZodType<AndroidVerification>;
export declare const manifestSchema: z.ZodType<unknown>;
export declare const verificationSchema: z.ZodType<unknown>;

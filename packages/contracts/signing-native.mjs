import { z } from "zod";

export const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const archiveDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const commitSha = z.string().regex(/^[a-f0-9]{40}$/);
export const executableName = z
  .string()
  .regex(/^[\p{L}\p{M}\p{N}_.-][\p{L}\p{M}\p{N} _.-]*$/u)
  .refine(
    (value) =>
      value !== "." &&
      value !== ".." &&
      value === value.normalize("NFC") &&
      new TextEncoder().encode(value).length <= 255
  );
export const bundleName = executableName.refine((value) =>
  /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*\.app$/u.test(value)
);
export const stageSchema = z.enum(["sign", "finalize", "dmg_sign", "dmg_finalize"]);
const iosStage = z.literal("ios_sign");
const androidStage = z.literal("android_sign");
const base64 = z
  .string()
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
  .refine(
    (value) =>
      value.length > 0 &&
      btoa(
        String.fromCharCode(...Uint8Array.from(atob(value), (character) => character.charCodeAt(0)))
      ) === value
  );
export const certificateChainSchema = z.array(base64.max(20_000)).min(1).max(8);
export const sourceMetadataSchema = z
  .object({
    source_sha: commitSha,
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/)
      .max(64),
    bundle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
    architecture: z.enum(["arm64", "x64", "universal"]),
  })
  .strict();
export const macosManifestSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: z.uuid(),
    generation: z.number().int().positive(),
    stage: stageSchema,
    project_id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/)
      .max(64),
    source_sha: commitSha,
    input_digest: archiveDigest,
    recipe_sha: commitSha,
    policy_digest: archiveDigest,
    team_id: z.string().regex(/^[A-Z0-9]{10}$/),
    bundle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
    bundle_name: bundleName,
    architecture: z.enum(["arm64", "x64", "universal"]),
    profile: z.enum(["native", "electron"]),
    harden_electron_fuses: z.boolean().default(false),
    max_artifact_bytes: z.number().int().positive().max(2_000_000_000),
    max_unpacked_bytes: z.number().int().positive().max(8_000_000_000),
    notarization_id: z.uuid().optional(),
    notary_archive_sha256: sha256.optional(),
    template_digest: archiveDigest.optional(),
  })
  .strict()
  .refine(
    (value) =>
      !value.stage.endsWith("finalize") ||
      Boolean(value.notarization_id && value.notary_archive_sha256)
  )
  .refine((value) => value.stage !== "dmg_sign" || Boolean(value.template_digest));

export const notarizationCredentialsSchema = z
  .object({
    key_id: z.string().regex(/^[A-Z0-9]{10}$/),
    issuer_id: z.uuid(),
    private_key: z.string().min(100).max(10_000),
  })
  .strict();

export const credentialsSchema = z
  .object({
    certificate_p12: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(40_000),
    certificate_password: z.string().min(1).max(512),
    notarization: notarizationCredentialsSchema,
  })
  .strict();

export const macosGrantSchema = z.object({ chain: certificateChainSchema }).strict();

export const macosVerificationSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: z.uuid(),
    generation: z.number().int().positive(),
    stage: stageSchema,
    input_digest: archiveDigest,
    recipe_sha: commitSha,
    policy_digest: archiveDigest,
    team_id: z.string().regex(/^[A-Z0-9]{10}$/),
    bundle_id: z.string().min(1).max(255),
    version: z.string().min(1).max(64),
    architecture: z.enum(["arm64", "x64", "universal"]),
    codesign_verified: z.literal(true),
    timestamp_verified: z.literal(true),
    asar_integrity_verified: z.boolean(),
    notarization_id: z.uuid(),
    notarization_status: z.enum(["Submitted", "Accepted"]),
    notary_archive_sha256: sha256,
    gatekeeper_verified: z.boolean(),
    staple_verified: z.boolean(),
    files: z
      .array(
        z
          .object({
            path: z.enum(["signed.tar.gz", "product.zip", "signed.dmg", "product.dmg"]),
            size: z.number().int().positive(),
            sha256,
          })
          .strict()
      )
      .length(1),
  })
  .strict();

export const azureProfileSchema = z
  .object({
    endpoint: z
      .string()
      .url()
      .refine((value) => {
        const endpoint = new URL(value);
        return (
          endpoint.protocol === "https:" &&
          endpoint.hostname.endsWith(".codesigning.azure.net") &&
          endpoint.pathname === "/" &&
          !endpoint.search &&
          !endpoint.hash
        );
      }),
    account: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
    certificate_profile: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
    subject: z.string().min(1).max(512),
  })
  .strict();
export const windowsCredentialsSchema = z
  .object({
    tenant_id: z.uuid(),
    client_id: z.uuid(),
    client_secret: z.string().min(1).max(10_000),
  })
  .strict();
export const windowsGrantSchema = z.object({ tenant_id: z.uuid(), client_id: z.uuid() }).strict();
export const signedFileName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\.(?:exe|dll|node|msix)$/i);
export const windowsRecipeSchema = z.union([
  z
    .object({
      product_name: executableName,
      electron_version: z.string().regex(/^\d+\.\d+\.\d+$/),
      executable_name: executableName.refine((value) => value.endsWith(".exe")),
      installer: z.enum(["nsis", "squirrel"]),
      portable: z.boolean(),
    })
    .strict(),
  z.object({ installer: z.literal("none") }).strict(),
]);
export const windowsManifestSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: z.uuid(),
    generation: z.number().int().positive(),
    stage: z.literal("windows_sign"),
    project_id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    version: sourceMetadataSchema.shape.version,
    source_sha: commitSha,
    input_digest: archiveDigest,
    recipe_sha: commitSha,
    policy_digest: archiveDigest,
    bundle_id: sourceMetadataSchema.shape.bundle_id,
    architecture: z.enum(["x64", "arm64"]),
    windows: windowsRecipeSchema,
    azure: azureProfileSchema,
    max_artifact_bytes: z.number().int().positive().max(2_000_000_000),
    max_unpacked_bytes: z.number().int().positive().max(8_000_000_000),
  })
  .strict();
export const windowsVerificationSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: z.uuid(),
    generation: z.number().int().positive(),
    stage: z.literal("windows_sign"),
    input_digest: archiveDigest,
    recipe_sha: commitSha,
    policy_digest: archiveDigest,
    bundle_id: sourceMetadataSchema.shape.bundle_id,
    version: sourceMetadataSchema.shape.version,
    architecture: z.enum(["x64", "arm64"]),
    subject: azureProfileSchema.shape.subject,
    authenticode_verified: z.literal(true),
    timestamp_verified: z.literal(true),
    nested_signatures_verified: z.literal(true),
    files: z
      .array(
        z
          .object({
            path: z.union([
              z.enum(["product.exe", "product-portable.exe", "RELEASES"]),
              z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*-full\.nupkg$/),
              signedFileName,
            ]),
            size: z.number().int().positive(),
            sha256,
          })
          .strict()
      )
      .min(1)
      .max(64)
      .refine((files) => new Set(files.map((file) => file.path)).size === files.length),
  })
  .strict();
export const iosManifestSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: z.uuid(),
    generation: z.number().int().positive(),
    stage: iosStage,
    project_id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    input_digest: archiveDigest,
    recipe_sha: commitSha,
    policy_digest: archiveDigest,
    source_sha: commitSha,
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/)
      .max(64),
    architecture: z.literal("arm64"),
    team_id: z.string().regex(/^[A-Z0-9]{10}$/),
    bundle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
    input_kind: z.enum(["xcarchive", "ipa"]),
    // The app is signed as `<bundle_id>.<its own identifier>` instead of `bundle_id`.
    derive_bundle_id: z.boolean(),
    max_artifact_bytes: z.number().int().positive().max(1_000_000_000),
    max_unpacked_bytes: z.number().int().positive().max(4_000_000_000),
  })
  .strict();

export const IOS_MAX_EXTENSION_BUNDLES = 32;
const iosBundleId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/);

/** The `authorize-sign` body of an `ios_sign` stage: the derived app identifier, if any, and the extension identifiers it needs profiles for. */
export const iosAuthorizeInputSchema = z
  .object({
    operation: z.literal("ios_sign"),
    app_bundle: iosBundleId.optional(),
    bundles: z
      .array(iosBundleId)
      .max(IOS_MAX_EXTENSION_BUNDLES)
      .refine((bundles) => new Set(bundles).size === bundles.length),
  })
  .strict();

export const iosSourceMetadataSchema = z
  .object({
    platform: z.literal("ios"),
    architecture: z.literal("arm64"),
    bundle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/)
      .max(64),
    source_sha: commitSha,
  })
  .strict();

const iosExtensionProfilesSchema = z
  .record(iosBundleId, base64.max(200_000))
  .refine((profiles) => Object.keys(profiles).length <= IOS_MAX_EXTENSION_BUNDLES);

export const iosCredentialsSchema = z
  .object({
    certificate_p12: base64.max(40_000),
    certificate_password: z.string().min(1).max(512),
    provisioning_profile: base64.max(200_000),
    extension_profiles: iosExtensionProfilesSchema.optional(),
  })
  .strict();

export const iosDevelopmentCredentialsSchema = z
  .object({
    certificate_p12: base64.max(40_000),
    certificate_password: z.string().min(1).max(512),
  })
  .strict();

export const provisioningProfileSchema = base64.max(200_000);

export const iosProfilesUpdateSchema = z
  .object({
    provisioning_profile: base64.max(200_000).optional(),
    extension_profiles: iosExtensionProfilesSchema.optional(),
  })
  .strict()
  .refine((value) => value.provisioning_profile || value.extension_profiles);

export const iosGrantSchema = z
  .object({
    chain: certificateChainSchema,
    provisioning_profile: base64.max(200_000),
    extension_profiles: iosExtensionProfilesSchema.optional(),
  })
  .strict();

export const iosVerificationSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: z.uuid(),
    generation: z.number().int().positive(),
    stage: iosStage,
    input_digest: archiveDigest,
    recipe_sha: commitSha,
    policy_digest: archiveDigest,
    source_sha: commitSha,
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/)
      .max(64),
    architecture: z.literal("arm64"),
    team_id: z.string().regex(/^[A-Z0-9]{10}$/),
    bundle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
    codesign_verified: z.literal(true),
    identity_class: z.literal("Apple Development"),
    certificate_expiration: z.string().datetime({ offset: true }),
    profile_uuid: z.uuid(),
    profile_expiration: z.string().datetime({ offset: true }),
    profile_type: z.literal("development"),
    authorized_device_count: z.number().int().positive().max(100_000),
    files: z
      .array(
        z
          .object({ path: z.literal("signed.ipa"), size: z.number().int().positive(), sha256 })
          .strict()
      )
      .length(1),
  })
  .strict();

export const androidPackageName = z
  .string()
  .max(255)
  .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/);
const androidVersionCode = z.number().int().positive().max(2_100_000_000);

export const androidManifestSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: z.uuid(),
    generation: z.number().int().positive(),
    stage: androidStage,
    input_kind: z.literal("apk").optional(),
    project_id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    input_digest: archiveDigest,
    recipe_sha: commitSha,
    policy_digest: archiveDigest,
    source_sha: commitSha,
    version: sourceMetadataSchema.shape.version,
    package_name: androidPackageName,
    certificate_sha256: sha256,
    max_artifact_bytes: z.number().int().positive().max(2_000_000_000),
  })
  .strict();

export const androidSourceMetadataSchema = z
  .object({
    platform: z.literal("android"),
    package_name: androidPackageName,
    version: sourceMetadataSchema.shape.version,
    version_code: androidVersionCode,
    source_sha: commitSha,
  })
  .strict();

export const androidCredentialsSchema = z
  .object({
    keystore_p12: base64.max(100_000),
    store_password: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[^\r\n]+$/),
    key_alias: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^\r\n]+$/),
    key_password: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[^\r\n]+$/),
  })
  .strict();

export const androidGrantSchema = z.object({ chain: certificateChainSchema }).strict();

export const androidVerificationSchema = z
  .object({
    schema_version: z.literal(1),
    request_id: z.uuid(),
    generation: z.number().int().positive(),
    stage: androidStage,
    input_digest: archiveDigest,
    recipe_sha: commitSha,
    policy_digest: archiveDigest,
    source_sha: commitSha,
    version: sourceMetadataSchema.shape.version,
    version_code: androidVersionCode,
    package_name: androidPackageName,
    certificate_sha256: sha256,
    v1_verified: z.boolean(),
    v2_verified: z.literal(true),
    v3_verified: z.literal(true),
    files: z
      .array(
        z
          .object({ path: z.literal("signed.apk"), size: z.number().int().positive(), sha256 })
          .strict()
      )
      .length(1),
  })
  .strict();

export const manifestSchema = z.union([
  macosManifestSchema,
  windowsManifestSchema,
  iosManifestSchema,
  androidManifestSchema,
]);
export const verificationSchema = z.union([
  macosVerificationSchema,
  windowsVerificationSchema,
  iosVerificationSchema,
  androidVerificationSchema,
]);

import { z } from "zod";

export const SIGNING_MAX_ARCHIVE_BYTES = 2_000_000_000;
export const SIGNING_PART_BYTES = 8 * 1024 * 1024;
export const SIGNING_RETENTION_MS = 24 * 60 * 60 * 1000;

export const SigningPlatformSchema = z.enum(["windows", "macos", "ios", "android"]);
export type SigningPlatform = z.infer<typeof SigningPlatformSchema>;
export const SigningCredentialPlatformSchema = z.enum(["windows", "macos", "ios", "android"]);
export type SigningCredentialPlatform = z.infer<typeof SigningCredentialPlatformSchema>;
export const SigningStageSchema = z.enum([
  "sign",
  "finalize",
  "dmg_sign",
  "dmg_finalize",
  "windows_sign",
  "ios_sign",
  "android_sign",
]);
export type SigningStage = z.infer<typeof SigningStageSchema>;

export const SigningIosDistributionModeSchema = z.enum([
  "development",
  "ad-hoc",
  "testflight-internal",
  "testflight-external",
  "app-store",
]);
export type SigningIosDistributionMode = z.infer<typeof SigningIosDistributionModeSchema>;

export const SigningIosDistributionSchema = z
  .object({
    teamId: z.string().regex(/^[A-Z0-9]{10}$/),
    bundleId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/)
      .max(64),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type SigningIosDistribution = z.infer<typeof SigningIosDistributionSchema>;

const appleAppId = z.string().regex(/^[1-9]\d{0,20}$/);
const appleBuildId = z.string().regex(/^[a-zA-Z0-9-]{1,128}$/);

export const SigningTestFlightInputSchema = z
  .object({
    appId: appleAppId,
    buildId: appleBuildId,
    externalGroupId: appleBuildId.optional(),
    removeExternalGroupId: appleBuildId.optional(),
    removeInternal: z.literal(true).optional(),
    notifyMembers: z.literal(true).optional(),
  })
  .strict()
  .refine(
    ({ removeExternalGroupId, removeInternal, externalGroupId, notifyMembers }) =>
      (!removeExternalGroupId && !removeInternal) ||
      (!externalGroupId && !notifyMembers && !(removeInternal && removeExternalGroupId))
  );
export type SigningTestFlightInput = z.infer<typeof SigningTestFlightInputSchema>;

export const SigningTestFlightSchema = z
  .object({
    appId: appleAppId,
    bundleId: SigningIosDistributionSchema.shape.bundleId,
    builds: z
      .array(
        z
          .object({
            id: appleBuildId,
            version: z.string(),
            build: z.string(),
            processingState: z.string(),
            internalState: z.string().nullable(),
            externalState: z.string().nullable(),
            internalOnly: z.boolean(),
            expired: z.boolean(),
            expirationDate: z.string().nullable(),
            groups: z.array(z.string()),
            canPrepare: z.boolean(),
            canRemoveInternal: z.literal(true).optional(),
            externalAssignments: z
              .array(z.strictObject({ id: appleBuildId, name: z.string() }))
              .max(50)
              .optional(),
            externalGroup: z
              .strictObject({
                id: appleBuildId,
                name: z.string(),
                assigned: z.boolean(),
                autoNotify: z.boolean().nullable(),
                review: z
                  .strictObject({
                    contact: z.boolean(),
                    account: z.boolean(),
                    details: z.boolean(),
                    notes: z.boolean(),
                  })
                  .optional(),
              })
              .optional(),
          })
          .strict()
      )
      .max(5),
  })
  .strict();
export type SigningTestFlight = z.infer<typeof SigningTestFlightSchema>;

export const TestFlightEmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
const testerGroup = z.object({ id: appleBuildId, name: z.string(), internal: z.boolean() });
export type SigningTesterGroup = z.infer<typeof testerGroup>;
const targetGroup = z.object({ appId: appleAppId, groupId: appleBuildId });
export const SigningTesterActionSchema = z.discriminatedUnion("action", [
  targetGroup.extend({ action: z.literal("invite"), email: TestFlightEmailSchema }).strict(),
  targetGroup.extend({ action: z.enum(["resend", "remove"]), testerId: appleBuildId }).strict(),
  targetGroup.extend({ action: z.literal("create-code") }).strict(),
  targetGroup.extend({ action: z.literal("revoke-code"), codeId: z.uuid() }).strict(),
]);
export type SigningTesterAction = z.infer<typeof SigningTesterActionSchema>;

export const SigningTestersSchema = z.strictObject({
  appId: appleAppId,
  bundleId: SigningIosDistributionSchema.shape.bundleId,
  groups: z.array(testerGroup),
  groupId: appleBuildId.nullable(),
  canInvite: z.boolean(),
  testers: z.array(z.object({ id: appleBuildId, email: z.string().nullable(), state: z.string() })),
  truncated: z.boolean(),
  codes: z.array(
    z.object({
      id: z.uuid(),
      hint: z.string(),
      expiresAt: z.number().int(),
      status: z.enum(["active", "processing"]),
    })
  ),
});
export type SigningTesters = z.infer<typeof SigningTestersSchema>;
export const SigningTesterResultSchema = z.strictObject({
  code: z.string().optional(),
  expiresAt: z.number().int().optional(),
});
export type SigningTesterResult = z.infer<typeof SigningTesterResultSchema>;
export const SigningCodeRedemptionSchema = z.strictObject({
  code: z
    .string()
    .max(64)
    .transform((value) => value.toUpperCase().replace(/[\s-]/g, ""))
    .pipe(z.string().regex(/^[A-Z0-9]{20}$/)),
  email: TestFlightEmailSchema,
});

export const SIGNING_PUBLISH_INPUT_TEMPLATES = [
  "sourceRunId",
  "sourceCommitOid",
  "version",
  "requestId",
] as const;
export const SigningPublishInputTemplateSchema = z.enum(SIGNING_PUBLISH_INPUT_TEMPLATES);
export type SigningPublishInputTemplate = z.infer<typeof SigningPublishInputTemplateSchema>;

export const SigningPublishSchema = z
  .object({
    workflow: z.string().regex(/^[A-Za-z0-9][\w.-]{0,98}\.ya?ml$/),
    ref: z.string().min(1).max(256),
    inputs: z
      .record(z.string().regex(/^[A-Za-z_][\w-]{0,63}$/), SigningPublishInputTemplateSchema)
      .refine((inputs) => Object.keys(inputs).length <= 10, { message: "too_many_inputs" })
      .optional(),
  })
  .strict();
export type SigningPublish = z.infer<typeof SigningPublishSchema>;

export const SigningPublishDispatchInputSchema = z
  .object({
    ownerId: z.string().min(1),
    githubRepositoryId: z.string().regex(/^[1-9]\d*$/),
    fullName: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    workflow: SigningPublishSchema.shape.workflow,
    ref: SigningPublishSchema.shape.ref,
    inputs: z.record(z.string(), z.string().max(256)),
  })
  .strict();
export type SigningPublishDispatchInput = z.infer<typeof SigningPublishDispatchInputSchema>;

const SigningSourceRepositorySchema = z
  .object({
    id: z.string().regex(/^[1-9]\d*$/),
    fullName: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    workflowPath: z.string().regex(/^\.github\/workflows\/[\w.-]+\.ya?ml$/),
    releaseTagPattern: z
      .string()
      .max(100)
      .regex(/^\^.*\$$/)
      .optional(),
    artifactName: z.string().min(1).max(100),
    actorIds: z.array(z.number().int().positive()).min(1).max(32),
    events: z.array(z.string().min(1).max(64)).min(1).max(8),
    refs: z.array(z.string().min(1).max(256)).min(1).max(32),
    publish: SigningPublishSchema.optional(),
  })
  .strict()
  .superRefine((repository, context) => {
    if (repository.releaseTagPattern) {
      try {
        new RegExp(repository.releaseTagPattern);
      } catch {
        context.addIssue({ code: "custom", message: "signing_release_tag_pattern_invalid" });
      }
    }
  });

export const SigningMacosRecipeSchema = z
  .object({
    bundle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
    bundle_name: z.string().min(1).max(255),
    architecture: z.enum(["arm64", "x64", "universal"]),
    profile: z.enum(["native", "electron"]),
    harden_electron_fuses: z.boolean(),
    output_format: z.enum(["zip", "dmg"]),
    max_unpacked_bytes: z.number().int().positive().max(8_000_000_000),
  })
  .strict();

const SigningWindowsTargetShape = {
  bundle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
  architecture: z.enum(["x64", "arm64"]),
  max_unpacked_bytes: z.number().int().positive().max(8_000_000_000),
};

const SigningWindowsRecipeSchema = z.union([
  z
    .object({
      ...SigningWindowsTargetShape,
      product_name: z.string().min(1).max(255),
      electron_version: z.string().regex(/^\d+\.\d+\.\d+$/),
      executable_name: z.string().min(1).max(255),
      installer: z.enum(["nsis", "squirrel"]),
      portable: z.boolean(),
    })
    .strict(),
  // Signs the submitted files as they are, for builds that package their own installer.
  z.object({ ...SigningWindowsTargetShape, installer: z.literal("none") }).strict(),
]);

export const SigningIosRecipeSchema = z
  .object({
    bundle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/),
    architecture: z.literal("arm64"),
    max_unpacked_bytes: z.number().int().positive().max(8_000_000_000),
  })
  .strict();

const SigningAndroidRecipeSchema = z
  .object({
    package_name: z
      .string()
      .max(255)
      .regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/),
    certificate_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    credential_scope: z.enum(["account", "profile"]).optional(),
  })
  .strict();

const SigningProjectSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    enabled: z.literal(true),
    max_artifact_bytes: z.number().int().positive().max(SIGNING_MAX_ARCHIVE_BYTES),
    macos: SigningMacosRecipeSchema.optional(),
    windows: SigningWindowsRecipeSchema.optional(),
    ios: SigningIosRecipeSchema.optional(),
    android: SigningAndroidRecipeSchema.optional(),
  })
  .strict();

export const SigningPolicySchema = z
  .object({
    stage: SigningStageSchema,
    teamId: z
      .string()
      .regex(/^[A-Z0-9]{10}$/)
      .optional(),
    azure: z
      .object({
        endpoint: z.url().refine((value) => {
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
      .strict()
      .optional(),
    project: SigningProjectSchema,
    sourceRepositories: z.array(SigningSourceRepositorySchema).max(16),
    // Requests come from the account owner's browser upload instead of a GitHub source run.
    // "derived" signs each IPA as `<ios.bundle_id>.<its own identifier>`; "fixed" signs it as `ios.bundle_id`.
    upload: z.enum(["fixed", "derived"]).optional(),
  })
  .strict()
  .superRefine((policy, context) => {
    const platforms = [
      policy.project.macos,
      policy.project.windows,
      policy.project.ios,
      policy.project.android,
    ].filter(Boolean).length;
    if (platforms !== 1)
      context.addIssue({ code: "custom", message: "signing_policy_platform_ambiguous" });
    if (
      policy.upload
        ? policy.sourceRepositories.length > 0 || !policy.project.ios
        : policy.sourceRepositories.length === 0
    )
      context.addIssue({ code: "custom", message: "signing_policy_source_invalid" });
    if (policy.project.macos && (!policy.teamId || policy.stage !== "sign"))
      context.addIssue({ code: "custom", message: "signing_macos_policy_invalid" });
    if (policy.project.windows && (!policy.azure || policy.stage !== "windows_sign"))
      context.addIssue({ code: "custom", message: "signing_windows_policy_invalid" });
    if (policy.project.ios && (!policy.teamId || policy.stage !== "ios_sign"))
      context.addIssue({ code: "custom", message: "signing_ios_policy_invalid" });
    if (
      policy.project.android &&
      (policy.teamId || policy.azure || policy.stage !== "android_sign")
    )
      context.addIssue({ code: "custom", message: "signing_android_policy_invalid" });
  });
export type SigningPolicy = z.infer<typeof SigningPolicySchema>;

export const SigningProfileSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    revision: z.string().regex(/^[0-9a-f]{40}$/),
    policyDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    workflowOid: z.string().regex(/^[0-9a-f]{40}$/),
    workflowPath: z.string().regex(/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/),
    workflowSource: z.string().min(1).max(65_536),
    platform: SigningPlatformSchema,
    timeoutMinutes: z.number().int().min(1).max(360),
    enabled: z.boolean(),
    policy: SigningPolicySchema,
  })
  .strict();
export type SigningProfile = z.infer<typeof SigningProfileSchema>;

export const SigningProfileMetadataSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    revision: z.string().regex(/^[0-9a-f]{40}$/),
    platform: SigningPlatformSchema,
    workflowOid: z.string().regex(/^[0-9a-f]{40}$/),
    workflowPath: z.string().regex(/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/),
    enabled: z.boolean(),
    testFlight: z.boolean(),
    android: SigningAndroidRecipeSchema.optional(),
    approvedAt: z.number().int().positive(),
  })
  .strict();
export type SigningProfileMetadata = z.infer<typeof SigningProfileMetadataSchema>;

export const SigningSourceCredentialSchema = z
  .object({ token: z.string().min(1).max(512) })
  .strict();
export const SigningSourceCredentialStatusSchema = z
  .object({
    configured: z.boolean(),
    updatedAt: z.number().int().positive().nullable(),
    login: z.string().min(1).max(100).nullable(),
  })
  .strict();
export type SigningSourceCredentialStatus = z.infer<typeof SigningSourceCredentialStatusSchema>;
export const SigningSubmissionSchema = z
  .object({
    profile: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    platform: SigningPlatformSchema,
    sourceRepositoryId: z.string().min(1),
    sourceCommitOid: z.string().regex(/^[0-9a-f]{40}$/),
    sourceRunId: z.string().min(1).max(128),
    sourceDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    sourceSize: z.number().int().positive().max(SIGNING_MAX_ARCHIVE_BYTES),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/)
      .max(64),
  })
  .strict();
export type SigningSubmission = z.infer<typeof SigningSubmissionSchema>;

export const SigningRequestStateSchema = z.enum([
  "accepted",
  "awaiting_source",
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

export const SigningRequestSchema = z
  .object({
    id: z.uuid(),
    repositoryId: z.string().min(1),
    ownerId: z.string().min(1),
    profile: z.string(),
    profileRevision: z.string().regex(/^[0-9a-f]{40}$/),
    platform: SigningPlatformSchema,
    stage: SigningStageSchema,
    runId: z.string().uuid().nullable(),
    state: SigningRequestStateSchema,
    sourceDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    sourceSize: z.number().int().positive(),
    outputDigest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .nullable(),
    outputSize: z.number().int().positive().nullable(),
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
    completedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type SigningRequest = z.infer<typeof SigningRequestSchema>;

export interface SigningRequestEntry {
  request: SigningRequest;
  submission: SigningSubmission;
  failure: { reason: string; detail: string } | null;
  share?: string | null;
}

export const SigningRetryInputSchema = z.object({ runId: z.uuid().nullable() }).strict();

export const SigningCreateResponseSchema = z.object({ request: SigningRequestSchema }).strict();
export type SigningCreateResponse = z.infer<typeof SigningCreateResponseSchema>;

export const SIGNING_IPA_MAX_BYTES = 1_000_000_000;
/** `sourceRepositoryId` and `sourceRunId` of a submission created from a browser upload. */
export const SIGNING_UPLOAD_SOURCE = "upload";

/**
 * An IPA the account owner uploads from the browser, re-signed with the Apple team's development certificate:
 * as `bundleId` when given, otherwise as `gitedge.<team id>.<the IPA's own identifier>`.
 */
export const SigningIpaUploadInputSchema = z
  .object({
    bundleId: SigningIosRecipeSchema.shape.bundle_id.optional(),
    sourceDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    sourceSize: z.number().int().positive().max(SIGNING_IPA_MAX_BYTES),
  })
  .strict();
export type SigningIpaUploadInput = z.infer<typeof SigningIpaUploadInputSchema>;

export const SigningApkUploadInputSchema = SigningSubmissionSchema.pick({
  profile: true,
  sourceDigest: true,
  version: true,
}).extend({
  revision: SigningProfileSchema.shape.revision,
  sourceSize: SigningIpaUploadInputSchema.shape.sourceSize,
});
export type SigningApkUploadInput = z.infer<typeof SigningApkUploadInputSchema>;

export const SigningSourceUploadSchema = z
  .object({
    partSize: z.literal(SIGNING_PART_BYTES),
    partCount: z.number().int().positive(),
    receivedParts: z.array(z.number().int().positive()),
  })
  .strict();
export const SigningAcceptedResponseSchema = z
  .object({ request: SigningRequestSchema, source: SigningSourceUploadSchema })
  .strict();
export type SigningAcceptedResponse = z.infer<typeof SigningAcceptedResponseSchema>;

export const SigningMachineContextSchema = z
  .object({
    ownerId: z.string().min(1),
    runnerId: z.string().uuid(),
    runId: z.string().uuid(),
    requestId: z.uuid(),
    leaseExpiresAt: z.number().int().positive(),
    repositoryId: z.string().min(1),
    workflowOid: z.string().regex(/^[0-9a-f]{40}$/),
    profileRevision: z.string().regex(/^[0-9a-f]{40}$/),
    platform: SigningPlatformSchema,
    stage: SigningStageSchema,
    generation: z.number().int().positive(),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();
export type SigningMachineContext = z.infer<typeof SigningMachineContextSchema>;

export const SigningCreateInputSchema = z
  .object({
    requestId: z.uuid(),
    ownerId: z.string().min(1),
    repositoryId: z.string().min(1),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_.-]{16,128}$/),
    profile: SigningProfileSchema,
    submission: SigningSubmissionSchema,
    generation: z.number().int().positive(),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();
export type SigningCreateInput = z.infer<typeof SigningCreateInputSchema>;

export const SigningReconcileDispatchSchema = z
  .object({
    profile: SigningProfileSchema,
    submission: SigningSubmissionSchema,
    generation: z.number().int().positive(),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    stage: SigningStageSchema,
    inputDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    inputSize: z.number().int().positive().max(SIGNING_MAX_ARCHIVE_BYTES),
    previousVerification: z.unknown().nullable(),
  })
  .strict();
export type SigningReconcileDispatch = z.infer<typeof SigningReconcileDispatchSchema>;

const profileName = /^[a-z][a-z0-9-]{0,63}$/;
const bundleIdentifier = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/;
const githubNumericId = /^[1-9]\d*$/;
const githubFullName = /^[\w.-]+\/[\w.-]+$/;
const signingWorkflowPath = /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;

export const SigningTrustedSourcesSchema = z
  .object({
    own: z
      .object({
        login: z.string().min(1).max(100).nullable(),
        githubUserId: z.string().regex(githubNumericId),
      })
      .strict()
      .nullable(),
    repositories: z
      .array(
        z
          .object({
            githubRepositoryId: z.string().regex(githubNumericId),
            fullName: z.string().regex(githubFullName),
            addedAt: z.number().int().positive(),
          })
          .strict()
      )
      .max(64),
  })
  .strict();
export type SigningTrustedSources = z.infer<typeof SigningTrustedSourcesSchema>;
export const SigningTrustedSourceAddSchema = z
  .object({ fullName: z.string().regex(githubFullName).max(200) })
  .strict();
export const SigningTrustedSourceRemoveSchema = z
  .object({ githubRepositoryId: z.string().regex(githubNumericId) })
  .strict();

const SigningAppleWorkflowSchema = z
  .object({
    workflowPath: z.string().regex(signingWorkflowPath),
    workflowOid: z.string().regex(/^[0-9a-f]{40}$/),
    timeoutMinutes: z.number().int().min(1).max(360),
  })
  .strict();
export const SigningAppleTeamSettingsSchema = z
  .object({
    teamId: z.string().regex(/^[A-Z0-9]{10}$/),
    bundlePrefix: z
      .string()
      .max(100)
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)*$/)
      .optional(),
    ios: SigningAppleWorkflowSchema.optional(),
    macos: SigningAppleWorkflowSchema.optional(),
  })
  .strict();
export type SigningAppleTeamSettings = z.infer<typeof SigningAppleTeamSettingsSchema>;

export const SIGNING_CREDENTIAL_KINDS = [
  "apple-development",
  "apple-developer-id",
  "apple-connect",
  "windows",
  "android",
] as const;
export const SigningCredentialKindSchema = z.enum(SIGNING_CREDENTIAL_KINDS);
export type SigningCredentialKind = z.infer<typeof SigningCredentialKindSchema>;

export const SigningCredentialsStatusSchema = z
  .object({
    credentials: z
      .array(
        z
          .object({
            kind: SigningCredentialKindSchema,
            profile: z
              .object({
                name: SigningProfileSchema.shape.name,
                revision: SigningProfileSchema.shape.revision,
                packageName: SigningAndroidRecipeSchema.shape.package_name,
                certificateSha256: SigningAndroidRecipeSchema.shape.certificate_sha256,
              })
              .strict()
              .optional(),
            configured: z.boolean(),
            updatedAt: z.number().int().positive().nullable(),
          })
          .strict()
      )
      .min(SIGNING_CREDENTIAL_KINDS.length),
  })
  .strict();
export type SigningCredentialsStatus = z.infer<typeof SigningCredentialsStatusSchema>;

export const SigningAppleTeamStatusSchema = z
  .object({
    settings: SigningAppleTeamSettingsSchema.nullable(),
    profiles: z
      .array(
        z
          .object({
            bundleId: z.string().regex(bundleIdentifier),
            source: z.enum(["connect", "upload"]),
            expiresAt: z.number().int().positive().nullable(),
            updatedAt: z.number().int().positive(),
          })
          .strict()
      )
      .max(256),
  })
  .strict();
export type SigningAppleTeamStatus = z.infer<typeof SigningAppleTeamStatusSchema>;

export const SigningApplicationPlatformSchema = z.enum(["ios", "macos"]);
export type SigningApplicationPlatform = z.infer<typeof SigningApplicationPlatformSchema>;

export const SigningApplicationBundleSchema = z
  .object({
    identifier: z.string().regex(bundleIdentifier),
    name: z.string().min(1).max(64),
    capabilities: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/)).max(16),
  })
  .strict();
export type SigningApplicationBundle = z.infer<typeof SigningApplicationBundleSchema>;

// Events whose actor is someone with write access to the source repository.
export const SIGNING_APPLICATION_EVENTS = ["push", "workflow_dispatch"] as const;

/** What a source repository declares about itself; the source identity comes from its run, never from this body. */
export const SigningApplicationSchema = z
  .object({
    name: z.string().regex(profileName),
    platform: SigningApplicationPlatformSchema,
    artifactName: z.string().min(1).max(100),
    events: z
      .array(z.enum(SIGNING_APPLICATION_EVENTS))
      .min(1)
      .max(SIGNING_APPLICATION_EVENTS.length),
    releaseTagPattern: z
      .string()
      .max(100)
      .regex(/^\^.*\$$/)
      .optional(),
    maxArtifactBytes: z.number().int().positive().max(SIGNING_MAX_ARCHIVE_BYTES),
    ios: SigningIosRecipeSchema.optional(),
    macos: SigningMacosRecipeSchema.optional(),
    bundles: z.array(SigningApplicationBundleSchema).min(1).max(9).optional(),
  })
  .strict()
  .superRefine((application, context) => {
    const issue = (message: string) => context.addIssue({ code: "custom", message });
    if (Boolean(application.ios) !== (application.platform === "ios"))
      issue("signing_application_recipe_mismatch");
    if (Boolean(application.macos) !== (application.platform === "macos"))
      issue("signing_application_recipe_mismatch");
    if (application.releaseTagPattern) {
      try {
        new RegExp(application.releaseTagPattern);
      } catch {
        issue("signing_release_tag_pattern_invalid");
      }
      if (!application.events.includes("push")) issue("signing_application_release_event");
    }
    if (application.bundles) {
      const app = application.ios?.bundle_id;
      const identifiers = application.bundles.map((bundle) => bundle.identifier);
      if (
        !app ||
        identifiers[0] !== app ||
        identifiers.slice(1).some((identifier) => !identifier.startsWith(`${app}.`)) ||
        new Set(identifiers).size !== identifiers.length
      )
        issue("signing_application_bundles_invalid");
    }
  });
export type SigningApplication = z.infer<typeof SigningApplicationSchema>;

export const SigningApplicationStateSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "superseded",
]);
export type SigningApplicationState = z.infer<typeof SigningApplicationStateSchema>;

export const SigningApplicationEntrySchema = z
  .object({
    id: z.uuid(),
    state: SigningApplicationStateSchema,
    trust: z.enum(["own", "authorized"]),
    application: SigningApplicationSchema,
    source: z
      .object({
        repositoryId: z.string().regex(githubNumericId),
        fullName: z.string().regex(githubFullName),
        workflowPath: z.string().regex(/^\.github\/workflows\/[\w.-]+\.ya?ml$/),
        actorIds: z.array(z.number().int().positive()).min(1).max(32),
        refs: z.array(z.string().min(1).max(256)).min(1).max(32),
      })
      .strict(),
    createdAt: z.number().int().positive(),
    decidedAt: z.number().int().positive().nullable(),
    profileRevision: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .nullable(),
    provision: z
      .object({
        state: z.enum(["skipped", "succeeded", "failed"]),
        detail: z.string().max(500),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type SigningApplicationEntry = z.infer<typeof SigningApplicationEntrySchema>;

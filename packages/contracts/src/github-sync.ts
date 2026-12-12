import { z } from "zod";
import { GitBranchSchema, GitOidSchema, GitRefNameSchema } from "./forge";

export const GitHubSyncEvents = [
  "push",
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
] as const;
export type GitHubSyncEvent = (typeof GitHubSyncEvents)[number];
export const GitHubSyncInputSchema = z
  .object({
    owner: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/),
    repository: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_.-]{1,100}$/)
      .refine((s) => s !== "." && s !== ".."),
    allowVisibilityMismatch: z.boolean().default(false),
  })
  .strict();
export type GitHubSyncInput = z.input<typeof GitHubSyncInputSchema>;
export const GitHubSyncEnabledSchema = z.object({ enabled: z.boolean() }).strict();

export const GitHubSyncStatusSchema = z.enum([
  "pending",
  "running",
  "success",
  "conflict",
  "failed",
  "ignored",
]);
export type GitHubSyncStatus = z.infer<typeof GitHubSyncStatusSchema>;
export const GitHubSyncJobSchema = z.object({
  id: z.string(),
  direction: z.enum(["inbound", "outbound"]),
  event: z.string(),
  ref: GitRefNameSchema.optional(),
  status: GitHubSyncStatusSchema,
  errorCode: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  createdAt: z.number(),
  completedAt: z.number().nullable(),
});
export type GitHubSyncJob = z.infer<typeof GitHubSyncJobSchema>;
export const GitHubSyncConnectionSchema = z.object({
  id: z.string(),
  owner: z.string(),
  repository: z.string(),
  githubRepositoryId: z.number().int().positive(),
  githubUrl: z.url(),
  enabled: z.boolean(),
  runnerEnabled: z.boolean(),
  webhookReady: z.boolean(),
  errorCode: z.string().nullable(),
  lastSyncedAt: z.number().nullable(),
  pending: z.number().int(),
  pendingOutbound: z.number().int(),
  conflicts: z.number().int(),
  failed: z.number().int(),
  createdAt: z.number(),
});
export type GitHubSyncConnection = z.infer<typeof GitHubSyncConnectionSchema>;
export const GitHubSyncStateSchema = z.object({
  connection: GitHubSyncConnectionSchema.nullable(),
  jobs: z.array(GitHubSyncJobSchema).max(50),
  jobsTruncated: z.boolean().optional(),
});
export type GitHubSyncState = z.infer<typeof GitHubSyncStateSchema>;

const GitHubRefComparisonSchema = z.object({
  localOid: GitOidSchema.nullable(),
  githubOid: GitOidSchema.nullable(),
  lastSyncedOid: GitOidSchema.nullable(),
});
export const GitHubSyncCheckSchema = GitHubRefComparisonSchema.extend({
  branch: GitBranchSchema,
  status: z.enum(["unchanged", "inbound", "outbound", "conflict", "missing"]),
  matched: z.number().int().nonnegative(),
  differences: z
    .array(
      GitHubRefComparisonSchema.extend({
        ref: z.string(),
        status: z.enum(["inbound", "outbound", "conflict"]),
      })
    )
    .max(2000),
  checkedAt: z.number(),
});
export type GitHubSyncCheck = z.infer<typeof GitHubSyncCheckSchema>;

export const GitHubSyncTransferSchema = z
  .object({
    connectionId: z.uuid(),
    jobId: z.string().min(1),
    lease: z.uuid(),
    token: z.string().min(1).max(512),
    direction: z.enum(["inbound", "outbound"]),
    ref: z
      .string()
      .max(512)
      .refine(
        (v) =>
          /^(refs\/(heads|tags)\/|refs\/pull\/\d+\/head$)/.test(v) &&
          GitRefNameSchema.safeParse(v).success
      ),
    targetRef: z
      .string()
      .max(512)
      .refine((v) => /^refs\/(heads|tags)\//.test(v) && GitRefNameSchema.safeParse(v).success),
    before: GitOidSchema.nullable(),
    after: GitOidSchema,
    pullRequestId: z.string().optional(),
  })
  .strict();
export type GitHubSyncTransfer = z.infer<typeof GitHubSyncTransferSchema>;
export const GitTransferTimeouts = {
  prepare: 300_000,
  push: 120_000,
  lifetime: 720_000,
} as const;
export interface GitHubSyncTransferResult {
  status: "synced" | "unchanged" | "stale";
  ref: string;
  before: string;
  after: string;
}

const GitTransferRemoteSchema = z
  .object({
    url: z.url().refine((value) => {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        !url.port
      );
    }),
    authorization: z
      .string()
      .min(1)
      .max(4096)
      .regex(/^(?:Basic|Bearer) [^\r\n\0]+$/),
  })
  .strict();

export const GitTransferPlanSchema = z
  .object({
    source: GitTransferRemoteSchema,
    destination: GitTransferRemoteSchema,
    ref: GitHubSyncTransferSchema.shape.ref,
    targetRef: GitHubSyncTransferSchema.shape.targetRef,
    before: GitOidSchema,
    after: GitOidSchema,
  })
  .strict();
export type GitTransferPlan = z.infer<typeof GitTransferPlanSchema>;
export const GitTransferResultSchema = z
  .object({
    status: z.enum(["ready", "synced", "stale", "conflict", "failed"]),
    diagnostic: z.string().max(1024).optional(),
  })
  .strict();
export type GitTransferResult = z.infer<typeof GitTransferResultSchema>;
export const GitTransferRequestSchema = z.discriminatedUnion("operation", [
  z
    .object({ id: z.uuid(), operation: z.enum(["prepare", "push"]), plan: GitTransferPlanSchema })
    .strict(),
  z.object({ id: z.uuid(), operation: z.literal("cleanup") }).strict(),
]);

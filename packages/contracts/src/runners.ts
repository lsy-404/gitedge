import { z } from "zod";
import { NamespaceSlugSchema } from "./account";
import { RepositorySlugSchema } from "./repository-controls";
import { isJobPolicyLabel, isResourceLabel } from "../runner-scheduling.mjs";

export const RUNNER_TOKEN_PREFIX = "ge_runner_";
export const ACTION_JOB_TOKEN_PREFIX = "ge_job_";
export const RUNNER_LEASE_MS = 120_000;
export const GITHUB_RUNNER_LEASE_MS = 5 * 60_000;
export const RUNNER_LOG_BYTES = 16_384;
export const RUNNER_CAPACITY_STALE_MS = 45_000;
export const RUNNER_SOCKET_STALE_MS = 300_000;
export const RUNNER_REPORT_INTERVAL_MS = 600_000;
export const RUNNER_PRESENCE_STALE_MS = 1_500_000;
export const RUNNER_POLL_INTERVAL_MS = 60_000;
export const RUNNER_MAX_SLOTS = 16;
export const RUNNER_OFFER_TIMEOUT_MS = 15_000;
export const RUNNER_DECLINE_HOLD_MS = 30_000;
export const RUNNER_DISPATCH_FRAME_BYTES = 16_384;
export const RUNNER_DISPATCH_MAX_RUNNERS = 50;
export const RUNNER_DISPATCH_FRAME_LIMIT = 20;
export const RUNNER_DISPATCH_FRAME_WINDOW_MS = 10_000;
export const RUNNER_FAILURE_HOLD_THRESHOLD = 3;
export const RUNNER_FAILURE_HOLD_BASE_MS = 10 * 60_000;
export const RUNNER_FAILURE_HOLD_MAX_MS = 60 * 60_000;
export const RUNNER_SAMPLE_RETENTION_MS = 24 * 60 * 60_000;
export const RUNNER_CLAIM_CANDIDATE_LIMIT = 25;
export const RUNNER_SAMPLE_CLEANUP_LIMIT = 500;

export const RunnerKitDigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

export const RunnerCapacitySchema = z
  .object({
    os: z.enum(["linux", "macos", "windows"]),
    arch: z.enum(["x64", "arm64"]),
    isolation: z.enum(["host", "vm"]).optional(),
    vmMemoryBlock: z
      .object({
        availableMiB: z.number().int().nonnegative(),
        requiredMiB: z.number().int().positive(),
        startingMiB: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    cache: z
      .discriminatedUnion("supported", [
        z.object({ supported: z.literal(false) }).strict(),
        z
          .object({
            supported: z.literal(true),
            maxBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
            usedBytes: z.number().int().nonnegative(),
            reservedBytes: z.number().int().nonnegative(),
            entries: z.number().int().nonnegative(),
            hits: z.number().int().nonnegative(),
            misses: z.number().int().nonnegative(),
            evictions: z.number().int().nonnegative(),
          })
          .strict(),
      ])
      .optional(),
    cpus: z.number().int().min(1).max(512),
    load1: z.number().finite().nonnegative().nullable(),
    memTotalMb: z.number().int().positive().max(1_048_576),
    memFreeMb: z.number().int().nonnegative().max(1_048_576),
    diskFreeMb: z.number().int().nonnegative().max(1_048_576_000),
    tools: z.array(z.string().trim().min(1).max(100)).max(128),
    gpus: z
      .array(
        z
          .object({
            vendor: z.enum(["nvidia", "amd", "intel", "apple", "unknown"]),
            vramMb: z.number().int().positive().max(1_048_576).nullable(),
          })
          .strict()
      )
      .max(16)
      .nullable()
      .optional(),
    slots: z.number().int().min(1).max(RUNNER_MAX_SLOTS),
    busy: z.number().int().min(0).max(RUNNER_MAX_SLOTS),
    // Present when the broker runs from a published runner kit under the launcher.
    kit: z
      .object({
        digest: RunnerKitDigestSchema,
        failed: z
          .object({
            digest: RunnerKitDigestSchema,
            reason: z.string().regex(/^[a-z0-9_]{1,64}$/),
            detail: z.string().max(300).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((capacity) => capacity.memFreeMb <= capacity.memTotalMb)
  .refine((capacity) => capacity.busy <= capacity.slots);
export type RunnerCapacity = z.infer<typeof RunnerCapacitySchema>;

export const RunnerBudgetSchema = z
  .object({
    maxJobMinutes: z.number().int().min(1).max(360).optional(),
    dailyMinutes: z.number().int().min(1).max(1440).optional(),
    cost: z.number().int().min(0).max(100).optional(),
  })
  .strict();
export type RunnerBudget = z.infer<typeof RunnerBudgetSchema>;

export const RUNNER_TYPES = ["owned", "rented", "github-hosted", "colab"] as const;
export const RunnerTypeSchema = z.enum(RUNNER_TYPES);
export type RunnerType = z.infer<typeof RunnerTypeSchema>;
export const SLOT_RUNNER_TYPES = ["rented", "owned"] as const;
export const RegisteredRunnerTypeSchema = z.enum(SLOT_RUNNER_TYPES);
export type RegisteredRunnerType = z.infer<typeof RegisteredRunnerTypeSchema>;
export const ON_DEMAND_RUNNER_TYPES = ["github-hosted", "colab"] as const;
export const OnDemandRunnerTypeSchema = z.enum(ON_DEMAND_RUNNER_TYPES);
export type OnDemandRunnerType = z.infer<typeof OnDemandRunnerTypeSchema>;
export const DEFAULT_SLOT_PRIORITY: readonly RegisteredRunnerType[] = SLOT_RUNNER_TYPES;
export const DEFAULT_ON_DEMAND_PRIORITY: readonly OnDemandRunnerType[] = ON_DEMAND_RUNNER_TYPES;
export const SlotPrioritySchema = z
  .array(RegisteredRunnerTypeSchema)
  .length(SLOT_RUNNER_TYPES.length)
  .refine((types) => new Set(types).size === SLOT_RUNNER_TYPES.length);
export const OnDemandPrioritySchema = z
  .array(OnDemandRunnerTypeSchema)
  .length(ON_DEMAND_RUNNER_TYPES.length)
  .refine((types) => new Set(types).size === ON_DEMAND_RUNNER_TYPES.length);
export const RunnerTypeUpdateSchema = z.object({ type: RegisteredRunnerTypeSchema }).strict();
export const RunnerSettingsUpdateSchema = z
  .object({
    slotPriority: SlotPrioritySchema,
    onDemandPriority: OnDemandPrioritySchema,
    githubIncludedUsd: z.number().finite().min(0).max(1_000_000).nullable(),
    colabEnabled: z.boolean(),
  })
  .strict();
export interface RunnerSettings {
  slotPriority: RegisteredRunnerType[];
  onDemandPriority: OnDemandRunnerType[];
  githubIncludedUsd: number | null;
  colabEnabled: boolean;
}
// A paid Colab session lasts at most about 24 hours.
export const COLAB_SESSION_MAX_MS = 24 * 60 * 60_000;
export const COLAB_DISPATCH_STATES = [
  "pending",
  "starting",
  "running",
  "finished",
  "failed",
  "cancelled",
] as const;
export type ColabDispatchState = (typeof COLAB_DISPATCH_STATES)[number];
export const ColabAuthorizationCodeSchema = z
  .object({ code: z.string().trim().min(10).max(2048) })
  .strict();
export interface ColabAccount {
  email: string;
  connectedAt: number;
  balance: number | null;
  rateHourly: number | null;
  checkedAt: number | null;
  error: string | null;
}
export interface ColabDispatchSummary {
  jobId: string;
  state: ColabDispatchState;
  createdAt: number;
  error: string | null;
}
export interface RunnerOverviewColab {
  enabled: boolean;
  account: ColabAccount | null;
  recent: ColabDispatchSummary[];
}
export const GithubQuotaStateSchema = z.enum(["ok", "exhausted", "no-token", "forbidden", "error"]);
export type GithubQuotaState = z.infer<typeof GithubQuotaStateSchema>;
export interface GithubQuota {
  state: GithubQuotaState;
  includedUsedUsd: number;
  paidUsd: number;
  minutes: Array<{ sku: string; minutes: number }>;
  checkedAt: number | null;
  message: string | null;
}

// Lower is preferred; types missing from a stored priority sort last.
export function runnerTypeRank<T extends string>(priority: readonly T[], type: T): number {
  const index = priority.indexOf(type);
  return index === -1 ? priority.length : index;
}

export interface JobClaim {
  labels: string[];
  memMb: number;
  cpus: number;
  diskMb: number;
  gpuVendor: "nvidia" | "amd" | "intel" | "apple" | null;
  vramMb: number;
  tools: string[];
  minutes: number;
  preferCpu: boolean;
  valid: boolean;
}

export const RunnerScopeSchema = z
  .object({
    owner: NamespaceSlugSchema,
    repository: RepositorySlugSchema.optional(),
  })
  .strict();
export const RunnerLabelsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_. -]+$/)
  )
  .min(1)
  .max(40)
  .refine((labels) => new Set(labels.map((label) => label.toLowerCase())).size === labels.length);
export const RunnerClaimLabelSnapshotSchema = z
  .object({ runnerLabels: RunnerLabelsSchema })
  .strict();
export type RunnerClaimLabelSnapshot = z.infer<typeof RunnerClaimLabelSnapshotSchema>;
export function isRunnerSystemLabel(label: string): boolean {
  const normalized = label.toLowerCase();
  return (
    normalized === "self-hosted" ||
    ["linux", "macos", "windows", "x64", "arm", "arm64", "amd64", "x86_64", "aarch64"].includes(
      normalized
    ) ||
    isResourceLabel(normalized) ||
    isJobPolicyLabel(normalized)
  );
}
export const RunnerCustomLabelsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_. -]+$/)
  )
  .max(40)
  .refine((labels) => new Set(labels.map((label) => label.toLowerCase())).size === labels.length)
  .refine((labels) => labels.every((label) => !isRunnerSystemLabel(label)));
export const RegisterRunnerInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    scope: RunnerScopeSchema,
    labels: RunnerLabelsSchema.refine((labels) =>
      labels.every((label) => !isResourceLabel(label) && !isJobPolicyLabel(label))
    ),
  })
  .strict();
export type RegisterRunnerInput = z.infer<typeof RegisterRunnerInputSchema>;
export type RunnerScope = z.infer<typeof RunnerScopeSchema>;
export interface RegisteredRunner {
  id: string;
  name: string;
  scope: RunnerScope;
  labels: string[];
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}
export type RunnerJobKind = "gitedge" | "github";
export type RunnerJobConclusion = "success" | "failure" | "cancelled" | null;
export interface RunnerDeviceHealth {
  deviceId: string | null;
  status: "online" | "degraded" | "offline" | "pending" | "planned" | "disabled" | "unknown";
  lastSeen: number | null;
  cpuPercent: number | null;
  memoryPercent: number | null;
  disks: Array<{ path: string; totalBytes: number; usedPercent: number }>;
}
export interface RunnerOverviewRunner extends RegisteredRunner {
  type: RunnerType;
  state: "idle" | "busy" | "held" | "offline";
  capacity: RunnerCapacity | null;
  capacityReportedAt: number | null;
  budget: RunnerBudget | null;
  usedMinutes24h: number;
  heldUntil: number | null;
  consecutiveFailures: number;
  current: {
    kind: RunnerJobKind;
    id: string;
    repository: string;
    startedAt: number;
  } | null;
  stats24h: {
    success: number;
    failure: number;
    cancelled: number;
    busyMinutes: number;
  };
  samples: Array<{
    minute: number;
    load1: number | null;
    memFreeMb: number | null;
    busy: boolean;
  }>;
  deviceHealth: RunnerDeviceHealth;
}
export interface RunnerOverviewGithubConnection {
  connectionId: string;
  repository: string;
  remote: string;
  enabled: boolean;
  runnerEnabled: boolean;
  errorCode: string | null;
  failureCount: number;
  lastSyncedAt: number | null;
  queued: number;
  oldestQueuedAt: number | null;
  pendingCleanup: number;
  lastJobAt: number | null;
}
export interface HostedRunnerSettings {
  connectionId: string;
  repository: string;
  repositoryId: string;
  enabledAt: number;
}
export interface PreviousRunnerAttempts {
  count: number;
  durationMs: number;
}
export interface RunnerOverviewQueueItem {
  previousAttempts?: PreviousRunnerAttempts;
  kind: RunnerJobKind;
  id: string;
  repository: string;
  labels: string[];
  claim: JobClaim;
  createdAt: number;
  blockedBy: Record<string, string[]>;
}
export interface RunnerOverview {
  generatedAt: number;
  publishedKitDigest?: string;
  slotPriority: RegisteredRunnerType[];
  onDemandPriority: OnDemandRunnerType[];
  githubIncludedUsd: number | null;
  githubQuota: GithubQuota;
  colab: RunnerOverviewColab;
  healthSource: { availability: "available" | "unavailable"; checkedAt: number };
  runners: RunnerOverviewRunner[];
  github: RunnerOverviewGithubConnection[];
  queue: RunnerOverviewQueueItem[];
  truncated: boolean;
}
export interface RunnerHistoryItem {
  previousAttempts?: PreviousRunnerAttempts;
  kind: RunnerJobKind;
  id: string;
  runnerId: string | null;
  repository: string;
  labels: string[];
  startedAt: number | null;
  completedAt: number | null;
  conclusion: RunnerJobConclusion;
  claimDelayMs: number;
  durationMs: number | null;
}
export interface RunnerHistory {
  items: RunnerHistoryItem[];
  nextBefore: string | null;
}
export const ActionJobIdentitySchema = z.object({
  runId: z.string().min(1),
  repositoryId: z.string().min(1),
  commitOid: z.string().regex(/^[0-9a-f]{40}$/),
});
export type ActionJobIdentity = z.infer<typeof ActionJobIdentitySchema>;
export const RunnerLeaseInputSchema = z
  .object({
    runId: z.string().uuid(),
    leaseToken: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export const RunnerCompleteInputSchema = RunnerLeaseInputSchema.extend({
  conclusion: z.enum(["success", "failure", "cancelled"]),
  log: z.string().max(RUNNER_LOG_BYTES),
}).strict();

export const GitHubRunnerWebhookSchema = z.object({
  action: z.enum(["queued", "in_progress", "completed"]),
  workflow_job: z.object({
    id: z.number().int().positive(),
    run_id: z.number().int().positive(),
    head_sha: z.string().regex(/^[0-9a-f]{40}$/),
    labels: z.array(z.string().min(1).max(100)).max(40),
  }),
});
export const GitHubRunnerDemandSchema = GitHubRunnerWebhookSchema.extend({
  connectionId: z.uuid(),
});
export const GitHubRunnerOperationSchema = z
  .object({
    operation: z.enum(["start", "status", "cleanup"]),
    id: z.uuid(),
    leaseHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
  })
  .strict();

export interface GitHubRunnerJobRecord {
  id: string;
  connection_id: string;
  github_job_id: number;
  github_run_id: number;
  head_oid: string;
  labels_json: string;
  status: "queued" | "running" | "completed";
  runner_id: string | null;
  github_runner_id: number | null;
  lease_hash: string | null;
  lease_expires_at: number | null;
  assigned: number;
  cleanup_pending: number;
  conclusion: "success" | "failure" | "cancelled" | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
}

import type { MergeCandidate } from "../../../../packages/contracts/src/merge-candidates";
import type { MergeRequirements } from "../../../../packages/contracts/src/merge-requirements";
import type { PublicProfile } from "../../../../packages/contracts/src/profiles";
import {
  SigningIosDistributionSchema,
  SigningTestFlightSchema,
  SigningTestersSchema,
  SigningTesterResultSchema,
} from "../../../../packages/contracts/src/signing";
import type {
  SigningAcceptedResponse,
  SigningIosDistribution,
  SigningIpaUploadInput,
  SigningApkUploadInput,
  SigningRequest,
  SigningRequestEntry,
  SigningTestFlight,
  SigningTestFlightInput,
  SigningTesterAction,
} from "../../../../packages/contracts/src/signing";
import type {
  AccountProfile,
  AccountPreferences,
} from "../../../../packages/contracts/src/account";
import type {
  AccessToken,
  CreateAccessTokenInput,
  CreatedAccessToken,
} from "../../../../packages/contracts/src/access-tokens";
import type { GitCredential, BrowserSession } from "../../../../packages/contracts/src/credentials";
import type {
  SigningKey,
  SigningKeyChallenge,
  GitSignature,
} from "../../../../packages/contracts/src/signatures";
import type {
  Organization,
  OrganizationMember,
  User,
} from "../../../../packages/contracts/src/account";
import {
  QuotaDetailSchema,
  type QuotaDetail,
  type Usage,
} from "../../../../packages/contracts/src/ops";
import type { AuditPage } from "../../../../packages/contracts/src/audit";
import type {
  CreatedInvitation,
  Invitation,
  OrganizationRole,
} from "../../../../packages/contracts/src/invitations";
import type {
  AdminGroup,
  AdminPage,
  AdminRepository,
  AdminStats,
  AdminUser,
  UpdateAdminUserInput,
} from "../../../../packages/contracts/src/admin";
import type {
  AccessBan,
  CreateAccessBan,
  IpAccessSettings,
  UpdateIpRpm,
} from "../../../../packages/contracts/src/ip-access";
import type { DeletedRepository } from "../../../../packages/contracts/src/lifecycle";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import type {
  LoginResponse,
  PasskeyAuthenticationOptions,
  PasskeyRegistrationOptions,
  PasskeySummary,
  ReauthInput,
  RecoveryCodes,
  RecoveryOptions,
  SecondFactorInput,
  SecondFactorOptions,
  SecuritySummary,
  TotpEnrollment,
} from "../../../../packages/contracts/src/security";
import type { DeployPlan } from "../../../../packages/contracts/src/deploy";
import type {
  GitHubSyncInput,
  GitHubSyncState,
  GitHubSyncCheck,
} from "../../../../packages/contracts/src/github-sync";
import type {
  ColabAccount,
  HostedRunnerSettings,
  RunnerHistory,
  GithubQuota,
  RunnerOverview,
  RunnerSettings,
} from "../../../../packages/contracts/src/runners";
import type {
  SigningCredentialsStatus,
  SigningCredentialKind,
  SigningSourceCredentialStatus,
  SigningProfileMetadata,
  SigningTrustedSources,
  SigningAppleTeamSettings,
  SigningAppleTeamStatus,
  SigningApplicationEntry,
} from "../../../../packages/contracts/src/signing";
import type { PagesSettings, UpdatePagesInput } from "../../../../packages/contracts/src/pages";
import type {
  ListNotificationsQuery,
  MarkNotificationsReadInput,
  NotificationPage,
  NotificationPreferences,
  NotificationUnreadCount,
} from "../../../../packages/contracts/src/notifications";
import type {
  CreateRepositoryWebhookInput,
  RepositoryWebhook,
  RepositoryWebhookDelivery,
  RepositoryWebhookDeliveryDetail,
  SavedRepositoryWebhook,
  UpdateRepositoryWebhookInput,
} from "../../../../packages/contracts/src/webhooks";
import type { AiSummaryState } from "../../../../packages/contracts/src/ai-summary";
import type {
  AgentProfile,
  AgentWebhookDelivery,
  AgentWebhookSettings,
} from "../../../../packages/contracts/src/agents";
import type { AgentFeedStatus } from "../../../../packages/contracts/src/agent-events";
import type {
  Actor,
  Agent,
  AgentSession,
  Assignee,
  CheckRun,
  Comment,
  Discussion,
  GitBlame,
  GitCommit,
  GitCodeSearch,
  GitCommitDetail,
  GitComparison,
  GitFile,
  GitFileList,
  GitGraph,
  GitPathHistory,
  GitRef,
  GitTree,
  GitTreeEntry,
  Issue,
  IssueReferences,
  ListPage,
  PullRequest,
  Repository,
  Review,
  WikiPage,
  WikiPageSummary,
  CreatedAgentSession,
  RenewedAgentSession,
} from "../../../../packages/contracts/src/forge";
import type {
  CreateReviewThreadInput,
  ReviewComment,
} from "../../../../packages/contracts/src/review-comments";
import type {
  CreateRepositoryImportInput,
  RepositoryImport,
} from "../../../../packages/contracts/src/imports";
import type {
  CommitRepositoryChangesResult,
  RepositoryBranch,
} from "../../../../packages/contracts/src/repository-controls";
import type {
  CreateReleaseInput,
  CreateTagInput,
  Release,
  ReleaseAsset,
  RepositoryTag,
  UpdateReleaseInput,
} from "../../../../packages/contracts/src/releases";
import type {
  ExplorePage,
  ExploreQuery,
  ExploreTopic,
  ForkRepositoryInput,
  ForkSyncResult,
  RepositorySocial,
  StarredPage,
  WatchLevel,
} from "../../../../packages/contracts/src/social";
import type { CommitPayload } from "./repositoryCommit";
import type {
  GithubOAuthStatus,
  SsoIdentity,
  SsoProviderSummary,
} from "../../../../packages/contracts/src/sso";
import type {
  BrowserAccounts,
  BrowserIdentity,
  BrowserView,
} from "../../../../packages/contracts/src/browser-accounts";
import type {
  ActionRun,
  ActionRunSummary,
  ActionWorkflowFile,
  CreateActionRunInput,
} from "../../../../packages/contracts/src/actions";
import type {
  AgentAssignmentPolicy,
  AssigneeCandidate,
  AssigneeRef,
  AssignmentRole,
  DocumentRevisionSummary,
  MemoryIndex,
  MemoryVisibility,
  RepositorySettings,
  RepositorySettingsUpdate,
  RevisionActor,
  CollaboratorRemoval,
  RevocationOutcome,
  Task,
  TaskCommit,
  TaskDetail,
  TaskDocument,
  TaskDocumentKind,
  TaskLink,
  TaskLinkKind,
  TaskReference,
  TaskStatus,
  TaskTable,
} from "../../../../packages/contracts/src/tasks";
import type {
  AutoMergeStatus,
  EnableAutoMergeInput,
  MergeMethod,
  PullMergeQueueStatus,
} from "../../../../packages/contracts/src/auto-merge";
import type {
  BranchProtectionInput,
  BranchProtectionRule,
  RepositoryCollaborator,
  RepositoryCommunity,
} from "../../../../packages/contracts/src/repository-controls";
import type { RepositoryRole } from "../../../../packages/contracts/src/forge";
import type { DashboardAttentionPage } from "../../../../packages/contracts/src/dashboard";

export type {
  Organization,
  OrganizationMember,
  User,
} from "../../../../packages/contracts/src/account";
export type { DeletedRepository } from "../../../../packages/contracts/src/lifecycle";
export type {
  ExplorePage,
  ExploreRepository,
  ExploreTopic,
  ForkSyncResult,
  RepositorySocial,
  StarredPage,
  WatchLevel,
} from "../../../../packages/contracts/src/social";
export type {
  AdminGroup,
  AdminPage,
  AdminRepository,
  AdminStats,
  AdminUser,
  AuditPage,
  CreatedInvitation,
  Invitation,
  OrganizationRole,
};
export type { AccessBan, IpAccessSettings } from "../../../../packages/contracts/src/ip-access";
export type { AuditEvent } from "../../../../packages/contracts/src/audit";
export type {
  CommitRepositoryChangesResult,
  RepositoryBranch,
} from "../../../../packages/contracts/src/repository-controls";
export type {
  CreateReleaseInput,
  CreateTagInput,
  Release,
  ReleaseAsset,
  RepositoryTag,
  UpdateReleaseInput,
} from "../../../../packages/contracts/src/releases";
export type {
  Actor,
  Agent,
  AgentSession,
  Assignee,
  CheckRun,
  Comment,
  Discussion,
  GitBlame,
  GitCommit,
  GitCodeSearch,
  GitCommitDetail,
  GitComparison,
  GitFile,
  GitFileList,
  GitGraph,
  GitPathHistory,
  GitRef,
  GitTree,
  GitTreeEntry,
  Issue,
  IssueReferences,
  ListPage,
  AutoMergeStatus,
  MergeRequirements,
  MergeMethod,
  PullMergeQueueStatus,
  PullRequest,
  Repository,
  Review,
  WikiPage,
  WikiPageSummary,
  CreatedAgentSession,
  RenewedAgentSession,
  ReviewComment,
};
export type ReviewThreadDraft = Pick<
  CreateReviewThreadInput,
  "body" | "path" | "side" | "line" | "startLine" | "diffHunk" | "pending"
>;
export type {
  BranchProtectionInput,
  BranchProtectionRule,
  RepositoryCollaborator,
  RepositoryCommunity,
  RepositoryCommunityFile,
} from "../../../../packages/contracts/src/repository-controls";
export type { RepositoryRole } from "../../../../packages/contracts/src/forge";
export type { DashboardAttentionPage } from "../../../../packages/contracts/src/dashboard";
export type { ActionRun, ActionRunSummary, ActionWorkflowFile, CreateActionRunInput };
export type { SsoIdentity, SsoProviderSummary };
export type {
  AgentAssignmentPolicy,
  AssigneeCandidate,
  AssigneeRef,
  AssignmentRole,
  DocumentRevisionSummary,
  MemoryIndex,
  MemoryVisibility,
  RepositorySettings,
  RepositorySettingsUpdate,
  RevisionActor,
  Task,
  TaskCommit,
  TaskDetail,
  TaskDocument,
  TaskDocumentKind,
  TaskLink,
  TaskLinkKind,
  TaskReference,
  TaskStatus,
  TaskTable,
};

export interface ApiErrorDetail {
  /** Seconds to wait before retrying, from Retry-After or the rate-limit body. */
  retryAfter?: number | null;
  quota?: QuotaDetail | null;
  /** Organizations that block an account deletion. */
  organizations?: string[];
}

export class ApiError extends Error {
  public readonly retryAfter: number | null;
  public readonly quota: QuotaDetail | null;
  public readonly organizations: string[];
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string | null = null,
    detail: ApiErrorDetail = {}
  ) {
    super(message);
    this.retryAfter = detail.retryAfter ?? null;
    this.quota = detail.quota ?? null;
    this.organizations = detail.organizations ?? [];
  }
}

export type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * Maps a failed request to localized text. `overrides` replaces the generic message for a status
 * with a message key that explains the failure in the context of the action; `fallbackKey` is used
 * when the failure carries no status-specific meaning.
 */
export function errorMessage(
  cause: unknown,
  t: Translate,
  overrides: Partial<Record<number, string>> = {},
  fallbackKey = "apiError"
): string {
  if (cause instanceof ApiError) {
    if (cause.code === "hosted_runner_repository_access") return t("hostedRunnerRepositoryAccess");
    if (cause.quota)
      return t("quotaReached", {
        resource: t(`quotaResource_${cause.quota.resource}`),
        used: formatQuotaValue(cause.quota.resource, cause.quota.used),
        limit: formatQuotaValue(cause.quota.resource, cause.quota.limit),
      });
    if (cause.status === 429 && cause.retryAfter !== null)
      return t("rateLimitedRetry", { seconds: cause.retryAfter });
    const override = overrides[cause.status];
    if (override) return t(override);
    if (cause.status === 403) return t("permissionDenied");
    if (cause.status === 404) return t("resourceNotFound");
    if (cause.status === 409) return t("conflictError");
    if (cause.status === 429) return t("rateLimited");
  }
  return t(fallbackKey);
}

function signingPath(path: string, repositoryId: string): string {
  return `/api/actions/signing${path}?repositoryId=${encodeURIComponent(repositoryId)}`;
}

/** Invite an existing user by username, or anyone through a one-time link bound to an email. */
export type InviteePayload = { identifier: string } | { email: string };

function organizationPath(slug: string): string {
  return `/api/forge/organizations/${encodeURIComponent(slug)}`;
}

export type { PublicProfile };

export function ssoAuthorizationUrl(value: string): URL | null {
  try {
    const target = new URL(value);
    if (target.protocol !== "https:" || target.username || target.password) return null;
    return target;
  } catch {
    return null;
  }
}

export interface SsoLogoutResponse {
  url: string | null;
  providerLogoutUnavailable: boolean;
}

interface ApiEnvelope<T> {
  data: T;
  truncated?: boolean;
  total?: number;
  nextCursor?: number | null;
  limit?: number;
}

let expectedUserId: string | null = null;
let expectedViewId = "account";

export function setExpectedIdentity(userId: string | null, agentSessionId?: string): void {
  expectedUserId = userId;
  expectedViewId = agentSessionId ?? "account";
}

export function expectedIdentityHeaders(path: string, method = "GET"): Record<string, string> {
  if (
    path === "/api/auth/session" ||
    path === "/api/auth/browser-session" ||
    (path === "/api/auth/accounts" && method === "GET")
  )
    return {};
  return {
    ...(expectedUserId ? { "X-GitEdge-Expected-User": expectedUserId } : {}),
    "X-GitEdge-Expected-View": expectedViewId,
  };
}

function request<T>(path: string, init?: RequestInit): Promise<T>;
function request(path: string, init: RequestInit | undefined, allowNoContent: true): Promise<void>;
async function request<T>(
  path: string,
  init?: RequestInit,
  allowNoContent = false
): Promise<T | void> {
  const envelope = await requestEnvelope<T>(path, init, allowNoContent);
  return envelope ? envelope.data : undefined;
}

async function requestPage<T>(path: string): Promise<ListPage<T>> {
  const envelope = await requestEnvelope<T[]>(path);
  if (!envelope || typeof envelope.truncated !== "boolean")
    throw new ApiError(200, "Invalid list response");
  const total = typeof envelope.total === "number" ? envelope.total : undefined;
  const nextCursor =
    typeof envelope.nextCursor === "number" || envelope.nextCursor === null
      ? envelope.nextCursor
      : undefined;
  return { items: envelope.data, truncated: envelope.truncated, total, nextCursor };
}

export interface CollaborationListQuery {
  state?: "open" | "closed" | "merged" | "all";
  q?: string;
  label?: string;
  author?: string;
  assignee?: string;
  category?: Discussion["category"];
  attention?: "me";
  limit?: number;
  cursor?: number;
}

function queryString(query: CollaborationListQuery | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== "") params.set(key, String(value));
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRetryAfter(value: unknown): number | null {
  const seconds = typeof value === "string" ? Number(value.trim()) : value;
  return typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0
    ? seconds
    : null;
}

function parseQuota(value: unknown): QuotaDetail | null {
  const parsed = QuotaDetailSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

interface ParsedErrorBody {
  message: string;
  code: string | null;
  retryAfter: number | null;
  quota: QuotaDetail | null;
  organizations: string[];
}

/** Reads both the `{ error: { code, message } }` envelope and the Gateway's flat rate-limit body. */
function parseErrorBody(body: string, statusText: string): ParsedErrorBody {
  const failure: ParsedErrorBody = {
    message: body || statusText,
    code: null,
    retryAfter: null,
    quota: null,
    organizations: [],
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return failure;
  }
  if (!isRecord(parsed)) return failure;
  failure.retryAfter = parseRetryAfter(parsed.retryAfter);
  const error = parsed.error;
  if (typeof error === "string") failure.message = error;
  else if (isRecord(error)) {
    if (typeof error.message === "string") failure.message = error.message;
    if (typeof error.code === "string") failure.code = error.code;
    failure.quota = parseQuota(error.quota);
    if (Array.isArray(error.organizations))
      failure.organizations = error.organizations.filter(
        (item): item is string => typeof item === "string"
      );
  }
  return failure;
}

/** Storage quotas are bytes; repository counts are shown as plain numbers. */
export function formatQuotaValue(resource: QuotaDetail["resource"], value: number): string {
  return resource === "storage" ? formatBytes(value) : String(value);
}

export function formatBytes(value: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? size : size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

async function requestEnvelope<T>(
  path: string,
  init?: RequestInit,
  allowNoContent = false
): Promise<ApiEnvelope<T> | void> {
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...expectedIdentityHeaders(path, (init?.method ?? "GET").toUpperCase()),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const body = await response.text();
    const failure = parseErrorBody(body, response.statusText);
    throw new ApiError(response.status, failure.message, failure.code, {
      retryAfter: parseRetryAfter(response.headers.get("Retry-After")) ?? failure.retryAfter,
      quota: failure.quota,
      organizations: failure.organizations,
    });
  }
  if (response.status === 204) {
    if (allowNoContent) return;
    throw new ApiError(response.status, "Expected a response body");
  }
  const envelope: ApiEnvelope<T> = await response.json();
  if (!envelope || typeof envelope !== "object" || !("data" in envelope)) {
    throw new ApiError(response.status, "Invalid response envelope");
  }
  return envelope;
}

function query(values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const value = params.toString();
  return value ? `?${value}` : "";
}

export interface DeployAccount {
  id: string;
  name: string;
}

export interface DeploySession {
  accounts: DeployAccount[];
  nonce: string;
}

export interface DeployResourceAvailability {
  id: string;
  exists: boolean;
}

function deployPath(name: string, repositoryId: string, ref: string): string {
  return `/api/deploy/${name}${query({ repositoryId, ref })}`;
}

function repositoryPath(repositoryId: string, resource: string): string {
  return `/api/forge/repositories/${encodeURIComponent(repositoryId)}/${resource}`;
}

function gitPath(repositoryId: string, resource: string): string {
  return `/api/git/repositories/${encodeURIComponent(repositoryId)}/${resource}`;
}

export function releaseAssetUrl(repositoryId: string, releaseId: string, assetId: string): string {
  return repositoryPath(
    repositoryId,
    `releases/${encodeURIComponent(releaseId)}/assets/${encodeURIComponent(assetId)}`
  );
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function rawFileUrl(
  owner: string,
  name: string,
  ref: string,
  path: string,
  download = false
): string {
  const base = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/raw/${encodePath(ref)}/${encodePath(path)}`;
  return download ? `${base}?download=1` : base;
}

export function archiveUrl(
  owner: string,
  name: string,
  ref: string,
  format: "zip" | "tar.gz"
): string {
  return `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/archive/${encodePath(ref)}.${format}`;
}

function actionsRepositoryPath(repositoryId: string, resource: string): string {
  return `/api/actions/repositories/${encodeURIComponent(repositoryId)}/${resource}`;
}

export const api = {
  gitOAuthAuthorize: (query: string) =>
    request<{ clientName: string; scopes: string[] }>(`/api/auth/git-oauth/authorize?${query}`),
  gitOAuthDecision: (input: Record<string, string | boolean>) =>
    request<{ redirectUrl: string }>("/api/auth/git-oauth/authorize", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  browserAccounts: () => request<BrowserAccounts>("/api/auth/accounts"),
  switchBrowserAccount: (userId: string) =>
    request<{ switched: boolean }>("/api/auth/accounts/switch", {
      method: "POST",
      body: JSON.stringify({ userId }),
    }),
  switchBrowserView: (payload: BrowserView) =>
    request<{ switched: boolean }>("/api/auth/accounts/view", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  removeBrowserAccount: (userId: string) =>
    request<{ removed: boolean; isCurrent: boolean }>(
      `/api/auth/accounts/${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    ),
  logoutAllBrowserAccounts: () =>
    request<{ loggedOut: boolean }>("/api/auth/accounts/logout-all", { method: "POST" }),
  usage: () => request<Usage>("/api/forge/usage"),
  runnerOverview: (signal?: AbortSignal) =>
    request<RunnerOverview>("/api/actions/runners/overview", { signal }),
  hostedRunnerSettings: () =>
    request<{ settings: HostedRunnerSettings | null }>("/api/forge/hosted-runner-settings"),
  enableHostedRunner: (connectionId: string) =>
    request<{ enabled: boolean; repository: string; repositoryId: string }>(
      "/api/forge/hosted-runner-settings",
      { method: "POST", body: JSON.stringify({ connectionId, includedOnlyConfirmed: true }) }
    ),
  disableHostedRunner: () =>
    request<{ enabled: boolean }>("/api/forge/hosted-runner-settings", { method: "DELETE" }),
  updateRunnerType: (runnerId: string, type: "owned" | "rented") =>
    request<{ id: string; type: "owned" | "rented" }>(
      `/api/actions/runners/${encodeURIComponent(runnerId)}/type`,
      { method: "PATCH", body: JSON.stringify({ type }) }
    ),
  updateRunnerSettings: (settings: RunnerSettings) =>
    request<RunnerSettings>("/api/actions/runners/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    }),
  startColabAuthorization: () =>
    request<{ url: string }>("/api/actions/colab/authorization", { method: "POST" }),
  connectColabAccount: (code: string) =>
    request<ColabAccount>("/api/actions/colab/account", {
      method: "PUT",
      body: JSON.stringify({ code }),
    }),
  disconnectColabAccount: () => request("/api/actions/colab/account", { method: "DELETE" }, true),
  refreshGithubQuota: () =>
    request<GithubQuota>("/api/actions/runners/github-quota/refresh", { method: "POST" }),
  updateRunnerLabels: (runnerId: string, labels: string[]) =>
    request<{ labels: string[] }>(`/api/actions/runners/${encodeURIComponent(runnerId)}/labels`, {
      method: "PUT",
      body: JSON.stringify({ labels }),
    }),
  removeRunner: (runnerId: string) =>
    request<{ revoked: true }>(`/api/actions/runners/${encodeURIComponent(runnerId)}`, {
      method: "DELETE",
    }),
  recentSigningRequests: (signal?: AbortSignal) =>
    request<{ requests: SigningRequestEntry[]; truncated: boolean }>(
      "/api/actions/signing/requests?recent=1",
      { signal }
    ),
  signingIosDistribution: (requestId: string, repositoryId: string) =>
    request<unknown>(
      `/api/actions/signing/requests/${encodeURIComponent(requestId)}/ios-distribution?repositoryId=${encodeURIComponent(repositoryId)}`
    ).then((data): SigningIosDistribution => SigningIosDistributionSchema.parse(data)),
  signingTestFlight: (
    repositoryId: string,
    profile: string,
    selection?: SigningTestFlightInput,
    reviewBuildId?: string
  ) =>
    request<unknown>(
      `${signingPath("/apple-team/testflight", repositoryId)}&profile=${encodeURIComponent(profile)}${reviewBuildId ? `&reviewBuildId=${encodeURIComponent(reviewBuildId)}` : ""}`,
      selection
        ? {
            method: "POST",
            body: JSON.stringify(selection),
          }
        : undefined
    ).then((data): SigningTestFlight => SigningTestFlightSchema.parse(data)),
  signingTesters: (repositoryId: string, profile: string, groupId?: string) =>
    request<unknown>(
      `${signingPath("/apple-team/testflight/testers", repositoryId)}&profile=${encodeURIComponent(profile)}${groupId ? `&groupId=${encodeURIComponent(groupId)}` : ""}`
    ).then((data) => SigningTestersSchema.parse(data)),
  signingTesterAction: (repositoryId: string, profile: string, action: SigningTesterAction) =>
    request<unknown>(
      `${signingPath("/apple-team/testflight/testers", repositoryId)}&profile=${encodeURIComponent(profile)}`,
      {
        method: "POST",
        body: JSON.stringify(action),
      }
    ).then((data) => SigningTesterResultSchema.parse(data)),
  redeemTestFlight: (code: string, email: string) =>
    request<{ accepted: true }>("/api/actions/signing/testflight/redeem", {
      method: "POST",
      body: JSON.stringify({ code, email }),
    }),
  signingRequestStatus: (repositoryId: string, id: string) =>
    request<SigningRequest>(
      `/api/actions/signing/requests/${encodeURIComponent(id)}?repositoryId=${encodeURIComponent(repositoryId)}`
    ),
  submitSigningIpa: (repositoryId: string, input: SigningIpaUploadInput) =>
    request<SigningAcceptedResponse>(signingPath("/ipa", repositoryId), {
      method: "POST",
      body: JSON.stringify(input),
    }),
  submitSigningApk: (repositoryId: string, input: SigningApkUploadInput) =>
    request<SigningAcceptedResponse>(signingPath("/apk", repositoryId), {
      method: "POST",
      body: JSON.stringify(input),
    }),
  uploadSigningSourcePart: (
    repositoryId: string,
    id: string,
    part: number,
    range: { start: number; size: number; total: number },
    digest: string,
    body: Blob
  ) =>
    request<unknown>(
      signingPath(`/requests/${encodeURIComponent(id)}/source/parts/${part}`, repositoryId),
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Range": `bytes ${range.start}-${range.start + range.size - 1}/${range.total}`,
          "X-Part-Digest": digest,
        },
        body,
      }
    ),
  completeSigningSource: (repositoryId: string, id: string) =>
    request<{ request: SigningRequest }>(
      signingPath(`/requests/${encodeURIComponent(id)}/source/complete`, repositoryId),
      { method: "POST" }
    ),
  signingDownloadUrl: (repositoryId: string, id: string) =>
    signingPath(`/requests/${encodeURIComponent(id)}/download`, repositoryId) + "&format=file",
  retrySigningRequest: (repositoryId: string, id: string, runId: string | null) =>
    request<SigningRequest>(
      `/api/actions/signing/requests/${encodeURIComponent(id)}/retry?repositoryId=${encodeURIComponent(repositoryId)}`,
      {
        method: "POST",
        body: JSON.stringify({ runId }),
      }
    ),
  signingProfiles: (repositoryId: string, signal?: AbortSignal) =>
    request<{ profiles: SigningProfileMetadata[] }>(
      `/api/actions/signing/profiles?repositoryId=${encodeURIComponent(repositoryId)}`,
      { signal }
    ),
  approveSigningProfile: (repositoryId: string, name: string) =>
    request<Omit<SigningProfileMetadata, "approvedAt">>(
      `/api/actions/signing/profiles?repositoryId=${encodeURIComponent(repositoryId)}`,
      { method: "POST", body: JSON.stringify({ name }) }
    ),
  signingSourceCredentialStatus: (repositoryId: string) =>
    request<SigningSourceCredentialStatus>(
      `/api/actions/signing/source-credential?repositoryId=${encodeURIComponent(repositoryId)}`
    ),
  installSigningSourceCredential: (repositoryId: string, token: string) =>
    request<SigningSourceCredentialStatus>(
      `/api/actions/signing/source-credential?repositoryId=${encodeURIComponent(repositoryId)}`,
      { method: "POST", body: JSON.stringify({ token }) }
    ),
  removeSigningSourceCredential: (repositoryId: string) =>
    request<SigningSourceCredentialStatus>(
      `/api/actions/signing/source-credential?repositoryId=${encodeURIComponent(repositoryId)}`,
      { method: "DELETE" }
    ),
  signingTrustedSources: (repositoryId: string, signal?: AbortSignal) =>
    request<SigningTrustedSources>(signingPath("/trusted-sources", repositoryId), { signal }),
  addSigningTrustedSource: (repositoryId: string, fullName: string) =>
    request<SigningTrustedSources>(signingPath("/trusted-sources", repositoryId), {
      method: "POST",
      body: JSON.stringify({ fullName }),
    }),
  removeSigningTrustedSource: (repositoryId: string, githubRepositoryId: string) =>
    request<SigningTrustedSources>(signingPath("/trusted-sources", repositoryId), {
      method: "DELETE",
      body: JSON.stringify({ githubRepositoryId }),
    }),
  signingAppleTeam: (repositoryId: string, signal?: AbortSignal) =>
    request<SigningAppleTeamStatus>(signingPath("/apple-team", repositoryId), { signal }),
  saveSigningAppleTeam: (repositoryId: string, settings: SigningAppleTeamSettings) =>
    request<SigningAppleTeamStatus>(signingPath("/apple-team", repositoryId), {
      method: "POST",
      body: JSON.stringify(settings),
    }),
  signingCredentials: (repositoryId: string, signal?: AbortSignal) =>
    request<SigningCredentialsStatus>(signingPath("/credentials", repositoryId), { signal }),
  installSigningCredential: (
    repositoryId: string,
    kind: SigningCredentialKind,
    credentials: unknown,
    profile?: { profile: string; revision: string }
  ) =>
    request<SigningCredentialsStatus>(signingPath("/credentials", repositoryId), {
      method: "POST",
      body: JSON.stringify({ kind, credentials, ...profile }),
    }),
  removeSigningCredential: (
    repositoryId: string,
    kind: SigningCredentialKind,
    profile?: { profile: string; revision: string }
  ) =>
    request<SigningCredentialsStatus>(signingPath("/credentials", repositoryId), {
      method: "DELETE",
      body: JSON.stringify({ kind, ...profile }),
    }),
  installSigningAppleProfile: (repositoryId: string, bundleId: string, profile: string) =>
    request<SigningAppleTeamStatus>(signingPath("/apple-team/profiles", repositoryId), {
      method: "POST",
      body: JSON.stringify({ profiles: { [bundleId]: profile } }),
    }),
  removeSigningAppleProfile: (repositoryId: string, bundleId: string) =>
    request<SigningAppleTeamStatus>(signingPath("/apple-team/profiles", repositoryId), {
      method: "DELETE",
      body: JSON.stringify({ bundleId }),
    }),
  signingApplications: (repositoryId: string, signal?: AbortSignal) =>
    request<{ applications: SigningApplicationEntry[] }>(
      signingPath("/applications", repositoryId),
      { signal }
    ),
  decideSigningApplication: (
    repositoryId: string,
    id: string,
    action: "approve" | "reject" | "provision"
  ) =>
    request<{ application: SigningApplicationEntry }>(
      signingPath(`/applications/${encodeURIComponent(id)}/${action}`, repositoryId),
      { method: "POST" }
    ),
  accountRunner: (signal?: AbortSignal) =>
    request<{ repository: Repository | null }>("/api/forge/account-runner", { signal }),
  createAccountRunner: () => request<Repository>("/api/forge/account-runner", { method: "POST" }),
  runnerHistory: (runnerId: string, before?: string | number, signal?: AbortSignal) => {
    const params = new URLSearchParams({ runner: runnerId, limit: "50" });
    if (before !== undefined) params.set("before", String(before));
    return request<RunnerHistory>(`/api/actions/runners/history?${params}`, { signal });
  },
  accountProfile: () => request<AccountProfile>("/api/auth/profile"),
  updateAccountProfile: (
    payload: Partial<Omit<AccountProfile, "preferences">> & {
      preferences?: Partial<AccountPreferences>;
    }
  ) =>
    request<AccountProfile>("/api/auth/profile", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  accessTokens: () => request<AccessToken[]>("/api/auth/access-tokens"),
  createAccessToken: (payload: CreateAccessTokenInput) =>
    request<CreatedAccessToken>("/api/auth/access-tokens", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  revokeAccessToken: (id: string) =>
    request<{ revoked: boolean }>(`/api/auth/access-tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  gitCredentials: () => request<GitCredential[]>("/api/auth/tokens"),
  revokeGitCredential: (id: string) =>
    request<{ revoked: boolean }>(`/api/auth/tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  browserSessions: () => request<BrowserSession[]>("/api/auth/web-sessions"),
  revokeBrowserSession: (id: string) =>
    request<{ revoked: boolean; isCurrent: boolean }>(
      `/api/auth/web-sessions/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),
  signingKeys: () => request<SigningKey[]>("/api/auth/signing-keys"),
  createSigningChallenge: (payload: { title: string; publicKey: string }) =>
    request<SigningKeyChallenge>("/api/auth/signing-keys/challenges", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  addSigningKey: (payload: { challengeId: string; signature: string }) =>
    request<SigningKey>("/api/auth/signing-keys", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  revokeSigningKey: (id: string) =>
    request<{ revoked: boolean }>(`/api/auth/signing-keys/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  commitSignature: (repositoryId: string, ref: string, oid: string) =>
    request<GitSignature>(gitPath(repositoryId, `signature${query({ ref, oid })}`)),
  tagSignature: (repositoryId: string, tag: string) =>
    request<GitSignature>(gitPath(repositoryId, `signature${query({ tag })}`)),
  login: (payload: { identifier: string; password: string }) =>
    request<LoginResponse>("/api/auth/login", { method: "POST", body: JSON.stringify(payload) }),
  completeLogin: (mfaToken: string, factor: SecondFactorInput) =>
    request<User>("/api/auth/login/second-factor", {
      method: "POST",
      body: JSON.stringify({ mfaToken, factor }),
    }),
  secondFactorOptions: (mfaToken: string) =>
    request<SecondFactorOptions>("/api/auth/login/second-factor/options", {
      method: "POST",
      body: JSON.stringify({ mfaToken }),
    }),
  passkeyLoginOptions: () =>
    request<PasskeyAuthenticationOptions>("/api/auth/login/passkey/options", { method: "POST" }),
  passkeyLogin: (challengeId: string, response: AuthenticationResponseJSON) =>
    request<User>("/api/auth/login/passkey", {
      method: "POST",
      body: JSON.stringify({ challengeId, response }),
    }),
  recoveryOptions: () => request<RecoveryOptions>("/api/auth/recovery/options"),
  resetPasswordWithRecoveryCode: (payload: {
    identifier: string;
    recoveryCode: string;
    newPassword: string;
  }) =>
    request<{ reset: boolean }>("/api/auth/recovery/password", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  requestPasswordResetEmail: (email: string) =>
    request<{ sent: boolean }>("/api/auth/recovery/email", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  confirmPasswordResetEmail: (payload: {
    token: string;
    newPassword: string;
    factor?: { method: "totp" | "recovery"; code: string };
  }) =>
    request<{ reset: boolean }>("/api/auth/recovery/email/confirm", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  verifyEmail: (token: string) =>
    request<{ verified: boolean }>("/api/auth/email/verify", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  security: () => request<SecuritySummary>("/api/auth/security"),
  reauthenticate: (input: ReauthInput) =>
    request<{ expiresAt: number }>("/api/auth/reauth", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  reauthPasskeyOptions: () =>
    request<SecondFactorOptions>("/api/auth/reauth/passkey/options", { method: "POST" }),
  changePassword: (newPassword: string) =>
    request<{ changed: boolean }>("/api/auth/security/password", {
      method: "POST",
      body: JSON.stringify({ newPassword }),
    }),
  setEmail: (email: string) =>
    request<{ sent: boolean }>("/api/auth/security/email", {
      method: "PUT",
      body: JSON.stringify({ email }),
    }),
  removeEmail: () =>
    request<{ removed: boolean }>("/api/auth/security/email", { method: "DELETE" }),
  enrollTotp: () => request<TotpEnrollment>("/api/auth/security/totp", { method: "POST" }),
  confirmTotp: (code: string) =>
    request<{ enabled: boolean; recoveryCodes?: string[] }>("/api/auth/security/totp/confirm", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  disableTotp: (payload: { password?: string; code: string }) =>
    request<{ enabled: boolean }>("/api/auth/security/totp/disable", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  regenerateRecoveryCodes: () =>
    request<RecoveryCodes>("/api/auth/security/recovery-codes", { method: "POST" }),
  passkeyRegistrationOptions: () =>
    request<PasskeyRegistrationOptions>("/api/auth/security/passkeys/options", {
      method: "POST",
    }),
  addPasskey: (name: string, response: RegistrationResponseJSON) =>
    request<{ passkey: PasskeySummary; recoveryCodes?: string[] }>("/api/auth/security/passkeys", {
      method: "POST",
      body: JSON.stringify({ name, response }),
    }),
  renamePasskey: (id: string, name: string) =>
    request<{ renamed: boolean }>(`/api/auth/security/passkeys/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  removePasskey: (id: string) =>
    request<{ removed: boolean }>(`/api/auth/security/passkeys/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  register: (payload: { identifier: string; password: string }) =>
    request<User>("/api/auth/register", { method: "POST", body: JSON.stringify(payload) }),
  logout: () => request("/api/auth/logout", { method: "POST" }, true),
  session: () => request<User>("/api/auth/session"),
  browserSession: () => request<BrowserIdentity>("/api/auth/browser-session"),
  githubOAuthStatus: () => request<GithubOAuthStatus>("/api/auth/github/config"),
  ssoProviders: () => request<SsoProviderSummary[]>("/api/auth/sso/providers"),
  ssoIdentities: () => request<SsoIdentity[]>("/api/auth/sso/identities"),
  linkSsoIdentity: (providerId: string, returnTo: string) =>
    request<{ url: string }>(`/api/auth/sso/${encodeURIComponent(providerId)}/link`, {
      method: "POST",
      body: JSON.stringify({ returnTo }),
    }),
  ssoStepUp: (providerId: string) =>
    request<{ requestId: string; nonce: string; url: string }>(
      `/api/auth/sso/${encodeURIComponent(providerId)}/step-up`,
      { method: "POST" }
    ),
  completeSsoStepUp: (
    providerId: string,
    input: { requestId: string; ticket: string; nonce: string }
  ) =>
    request<{ expiresAt: number }>(
      `/api/auth/sso/${encodeURIComponent(providerId)}/step-up-complete`,
      { method: "POST", body: JSON.stringify(input) }
    ),
  reauthSso: (providerId: string, returnTo: string) =>
    request<{ url: string }>(`/api/auth/sso/${encodeURIComponent(providerId)}/reauth`, {
      method: "POST",
      body: JSON.stringify({ returnTo }),
    }),
  logoutSsoIdentity: (providerId: string, identityId: string) =>
    request<SsoLogoutResponse>(`/api/auth/sso/${encodeURIComponent(providerId)}/logout`, {
      method: "POST",
      body: JSON.stringify({ identityId }),
    }),
  unlinkSsoIdentity: (identityId: string) =>
    request<{ unlinked: boolean }>(`/api/auth/sso/identities/${encodeURIComponent(identityId)}`, {
      method: "DELETE",
    }),
  repositories: () => request<Repository[]>("/api/forge/repositories"),
  publicProfile: (owner: string) =>
    request<PublicProfile>(`/api/forge/profiles/${encodeURIComponent(owner)}`),
  repository: (owner: string, repo: string) =>
    request<Repository>(
      `/api/forge/repositories/by-name/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    ),
  createRepository: (payload: {
    name: string;
    owner: string;
    description: string;
    visibility: "public" | "private";
    initializeReadme: boolean;
  }) =>
    request<Repository>("/api/forge/repositories", {
      method: "POST",
      body: JSON.stringify({
        slug: payload.name,
        owner: payload.owner,
        description: payload.description,
        visibility: payload.visibility,
        initializeReadme: payload.initializeReadme,
      }),
    }),
  explore: (filters: Partial<Pick<ExploreQuery, "sort" | "q" | "topic" | "cursor" | "limit">>) =>
    request<ExplorePage>(`/api/forge/explore${query(filters)}`),
  exploreTopics: () => request<ExploreTopic[]>("/api/forge/explore/topics"),
  starredRepositories: (cursor?: string) =>
    request<StarredPage>(`/api/forge/stars${query({ cursor })}`),
  repositorySocial: (repositoryId: string) =>
    request<RepositorySocial>(repositoryPath(repositoryId, "social")),
  setStar: (repositoryId: string, starred: boolean) =>
    request<RepositorySocial>(repositoryPath(repositoryId, "star"), {
      method: starred ? "PUT" : "DELETE",
    }),
  setWatchLevel: (repositoryId: string, level: WatchLevel) =>
    request<RepositorySocial>(repositoryPath(repositoryId, "watch"), {
      method: "PUT",
      body: JSON.stringify({ level }),
    }),
  setRepositoryTopics: (repositoryId: string, topics: string[]) =>
    request<{ topics: string[] }>(repositoryPath(repositoryId, "topics"), {
      method: "PUT",
      body: JSON.stringify({ topics }),
    }),
  forks: (repositoryId: string) => requestPage<Repository>(repositoryPath(repositoryId, "forks")),
  forkRepository: (repositoryId: string, payload: ForkRepositoryInput) =>
    request<Repository>(repositoryPath(repositoryId, "forks"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  syncFork: (repositoryId: string, branch: string) =>
    request<ForkSyncResult>(gitPath(repositoryId, "fork-sync"), {
      method: "POST",
      body: JSON.stringify({ branch }),
    }),
  importRepository: (payload: CreateRepositoryImportInput) =>
    request<RepositoryImport>("/api/forge/repository-imports", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  repositoryImports: () => request<RepositoryImport[]>("/api/forge/repository-imports"),
  repositoryImport: (id: string) =>
    request<RepositoryImport>(`/api/forge/repository-imports/${encodeURIComponent(id)}`),
  retryRepositoryImport: (id: string) =>
    request<RepositoryImport>(`/api/forge/repository-imports/${encodeURIComponent(id)}/retry`, {
      method: "POST",
    }),
  organizations: () => request<Organization[]>("/api/forge/organizations"),
  createOrganization: (payload: { slug: string; displayName: string; description: string }) =>
    request<Organization>("/api/forge/organizations", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  organization: (slug: string) =>
    request<Organization>(`/api/forge/organizations/${encodeURIComponent(slug)}`),
  organizationMembers: (slug: string) =>
    request<OrganizationMember[]>(`/api/forge/organizations/${encodeURIComponent(slug)}/members`),
  inviteOrganizationMember: (slug: string, payload: InviteePayload & { role: OrganizationRole }) =>
    request<CreatedInvitation>(`${organizationPath(slug)}/invitations`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  organizationInvitations: (slug: string) =>
    request<Invitation[]>(`${organizationPath(slug)}/invitations`),
  cancelOrganizationInvitation: (slug: string, id: string) =>
    request(`${organizationPath(slug)}/invitations/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  updateOrganizationMember: (slug: string, identifier: string, role: OrganizationRole) =>
    request<OrganizationMember>(
      `${organizationPath(slug)}/members/${encodeURIComponent(identifier)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ role }),
      }
    ),
  organizationAuditLog: (slug: string, cursor?: string) =>
    request<AuditPage>(`${organizationPath(slug)}/audit-log${query({ cursor })}`),
  myInvitations: () => request<Invitation[]>("/api/forge/invitations"),
  resolveInvitation: (id: string, action: "accept" | "decline") =>
    request<Invitation>(`/api/forge/invitations/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
    }),
  invitationByToken: (token: string, action: "lookup" | "accept" | "decline") =>
    request<Invitation>(`/api/forge/invitations/${action}`, {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  accountAuditLog: (cursor?: string) =>
    request<AuditPage>(`/api/auth/audit-log${query({ cursor })}`),
  deleteAccount: (confirm: string) =>
    request(
      "/api/auth/account/delete",
      { method: "POST", body: JSON.stringify({ confirm }) },
      true
    ),
  exportAccount: async (): Promise<Blob> => {
    const response = await fetch("/api/auth/account/export", {
      credentials: "include",
      headers: expectedIdentityHeaders("/api/auth/account/export"),
    });
    if (!response.ok) {
      const failure = parseErrorBody(await response.text(), response.statusText);
      throw new ApiError(response.status, failure.message, failure.code);
    }
    return response.blob();
  },
  adminUsers: (params: { q?: string; cursor?: string }) =>
    request<AdminPage<AdminUser>>(`/api/auth/admin/users${query(params)}`),
  adminRepositories: (params: { q?: string; cursor?: string }) =>
    request<AdminPage<AdminRepository>>(`/api/auth/admin/repositories${query(params)}`),
  adminGroups: () => request<AdminGroup[]>("/api/auth/admin/groups"),
  adminStats: () => request<AdminStats>("/api/auth/admin/stats"),
  adminAccessBans: () => request<AccessBan[]>("/api/auth/admin/access-bans"),
  createAdminAccessBan: (payload: CreateAccessBan) =>
    request<AccessBan>("/api/auth/admin/access-bans", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  removeAdminAccessBan: (id: string) =>
    request<{ id: string; removed: boolean }>(
      `/api/auth/admin/access-bans/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
      }
    ),
  adminIpRpm: () => request<IpAccessSettings>("/api/auth/admin/ip-rpm"),
  updateAdminIpRpm: (payload: UpdateIpRpm) =>
    request<IpAccessSettings>("/api/auth/admin/ip-rpm", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  setAdminUserDisabled: (id: string, disabled: boolean) =>
    request<{ id: string; disabled: boolean; revocationIncomplete: boolean }>(
      `/api/auth/admin/users/${encodeURIComponent(id)}/${disabled ? "disable" : "enable"}`,
      { method: "POST" }
    ),
  updateAdminUser: (id: string, payload: UpdateAdminUserInput) =>
    request<{ id: string; groupKey: string; siteAdmin: boolean }>(
      `/api/auth/admin/users/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(payload) }
    ),
  removeOrganizationMember: async (slug: string, identifier: string): Promise<boolean> => {
    const envelope = await requestEnvelope<RevocationOutcome>(
      `/api/forge/organizations/${encodeURIComponent(slug)}/members/${encodeURIComponent(identifier)}`,
      { method: "DELETE" },
      true
    );
    return envelope?.data.revocationIncomplete === true;
  },
  deleteOrganization: (slug: string, confirm: string) =>
    request(
      `/api/forge/organizations/${encodeURIComponent(slug)}`,
      { method: "DELETE", body: JSON.stringify({ confirm }) },
      true
    ),
  deleteRepository: (repositoryId: string, confirm: string) =>
    request<{ deletedAt: number; purgeAfter: number } & RevocationOutcome>(
      `/api/forge/repositories/${encodeURIComponent(repositoryId)}`,
      { method: "DELETE", body: JSON.stringify({ confirm }) }
    ),
  transferRepository: (repositoryId: string, payload: { owner: string; confirm: string }) =>
    request<Repository & RevocationOutcome>(repositoryPath(repositoryId, "transfer"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deletedRepositories: () => requestPage<DeletedRepository>("/api/forge/deleted-repositories"),
  restoreRepository: (repositoryId: string) =>
    request<Repository>(
      `/api/forge/deleted-repositories/${encodeURIComponent(repositoryId)}/restore`,
      { method: "POST" }
    ),
  purgeRepository: (repositoryId: string, confirm: string) =>
    request<{ purged: boolean }>(
      `/api/forge/deleted-repositories/${encodeURIComponent(repositoryId)}`,
      { method: "DELETE", body: JSON.stringify({ confirm }) }
    ),
  refs: (repositoryId: string) => request<GitRef[]>(gitPath(repositoryId, "refs")),
  tree: (repositoryId: string, ref: string, path: string) =>
    request<GitTree>(gitPath(repositoryId, `tree${query({ ref, path })}`)),
  file: (repositoryId: string, ref: string, path: string) =>
    request<GitFile>(gitPath(repositoryId, `file${query({ ref, path })}`)),
  searchCode: (
    repositoryId: string,
    ref: string,
    oid: string,
    q: string,
    path?: string,
    cursor?: string
  ) =>
    request<GitCodeSearch>(
      gitPath(repositoryId, `search-code${query({ ref, oid, q, path, cursor })}`)
    ),
  repositoryBranches: (repositoryId: string) =>
    request<RepositoryBranch[]>(gitPath(repositoryId, "branches")),
  createRepositoryBranch: (
    repositoryId: string,
    payload: { name: string; source: string; expectedOid: string }
  ) =>
    request<{ name: string; oid: string }>(gitPath(repositoryId, "branches"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteRepositoryBranch: (repositoryId: string, payload: { name: string; expectedOid: string }) =>
    request<{ deleted: boolean }>(gitPath(repositoryId, "branches"), {
      method: "DELETE",
      body: JSON.stringify(payload),
    }),
  repositoryTags: (repositoryId: string) =>
    requestPage<RepositoryTag>(gitPath(repositoryId, "tags")),
  createRepositoryTag: (repositoryId: string, payload: CreateTagInput) =>
    request<RepositoryTag>(gitPath(repositoryId, "tags"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteRepositoryTag: (repositoryId: string, payload: { name: string; expectedOid: string }) =>
    request<{ deleted: boolean }>(gitPath(repositoryId, "tags"), {
      method: "DELETE",
      body: JSON.stringify(payload),
    }),
  releases: (repositoryId: string) =>
    requestPage<Release>(repositoryPath(repositoryId, "releases")),
  latestRelease: (repositoryId: string) =>
    request<Release>(repositoryPath(repositoryId, "releases/latest")),
  createRelease: (repositoryId: string, payload: CreateReleaseInput) =>
    request<Release>(repositoryPath(repositoryId, "releases"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateRelease: (repositoryId: string, releaseId: string, payload: UpdateReleaseInput) =>
    request<Release>(repositoryPath(repositoryId, `releases/${encodeURIComponent(releaseId)}`), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteRelease: (repositoryId: string, releaseId: string) =>
    request<{ deleted: boolean }>(
      repositoryPath(repositoryId, `releases/${encodeURIComponent(releaseId)}`),
      { method: "DELETE" }
    ),
  uploadReleaseAsset: (repositoryId: string, releaseId: string, file: File) =>
    request<ReleaseAsset>(
      repositoryPath(
        repositoryId,
        `releases/${encodeURIComponent(releaseId)}/assets${query({ name: file.name })}`
      ),
      {
        method: "PUT",
        body: file,
        headers: { "Content-Type": file.type || "application/octet-stream" },
      }
    ),
  deleteReleaseAsset: (repositoryId: string, releaseId: string, assetId: string) =>
    request<{ deleted: boolean }>(
      repositoryPath(
        repositoryId,
        `releases/${encodeURIComponent(releaseId)}/assets/${encodeURIComponent(assetId)}`
      ),
      { method: "DELETE" }
    ),
  commitRepositoryChanges: (repositoryId: string, payload: CommitPayload) => {
    const form = new FormData();
    form.set("manifest", JSON.stringify(payload.manifest));
    for (const [part, content] of payload.files) form.set(part, content);
    return request<CommitRepositoryChangesResult>(gitPath(repositoryId, "commit"), {
      method: "POST",
      body: form,
    });
  },
  fileList: (repositoryId: string, ref: string) =>
    request<GitFileList>(gitPath(repositoryId, `files${query({ ref })}`)),
  pathHistory: (repositoryId: string, ref: string, path: string, cursor?: string | null) =>
    request<GitPathHistory>(
      gitPath(repositoryId, `history${query({ ref, path, cursor: cursor ?? undefined })}`)
    ),
  blame: (repositoryId: string, ref: string, path: string) =>
    request<GitBlame>(gitPath(repositoryId, `blame${query({ ref, path })}`)),
  commitDetail: (repositoryId: string, oid: string) =>
    request<GitCommitDetail>(gitPath(repositoryId, `commit-diff${query({ oid })}`)),
  commits: (repositoryId: string, ref: string, offset: number, limit: number) =>
    request<GitCommit[]>(gitPath(repositoryId, `commits${query({ ref, offset, limit })}`)),
  graph: (repositoryId: string, ref: string, limit: number) =>
    request<GitGraph>(gitPath(repositoryId, `graph${query({ ref, limit })}`)),
  compare: (
    repositoryId: string,
    base: string,
    head: string,
    headSessionId?: string | null,
    headRepositoryId?: string | null
  ) =>
    request<GitComparison>(
      gitPath(
        repositoryId,
        `compare${query({
          base,
          head,
          headSessionId: headSessionId ?? undefined,
          headRepositoryId: headRepositoryId ?? undefined,
        })}`
      )
    ),
  createCloneToken: (payload: {
    repositoryId: string;
    name: string;
    permission: "read" | "write";
    ttlSeconds: number;
  }) =>
    request<{ id: string; token: string; expiresAt: number }>("/api/auth/tokens", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  issues: (repositoryId: string, query?: CollaborationListQuery) =>
    requestPage<Issue>(`${repositoryPath(repositoryId, "issues")}${queryString(query)}`),
  issue: (repositoryId: string, number: number) =>
    request<Issue>(repositoryPath(repositoryId, `issues/${number}`)),
  createIssue: (
    repositoryId: string,
    payload: { title: string; body: string; labels?: string[] }
  ) =>
    request<Issue>(repositoryPath(repositoryId, "issues"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateIssue: (
    repositoryId: string,
    number: number,
    payload: Partial<Pick<Issue, "title" | "body" | "state" | "labels">>
  ) =>
    request<Issue>(repositoryPath(repositoryId, `issues/${number}`), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  pulls: (repositoryId: string, query?: CollaborationListQuery) =>
    requestPage<PullRequest>(
      `${repositoryPath(repositoryId, "pull-requests")}${queryString(query)}`
    ),
  pull: (repositoryId: string, number: number) =>
    request<PullRequest>(repositoryPath(repositoryId, `pull-requests/${number}`)),
  createPullRequest: (
    repositoryId: string,
    payload: {
      title: string;
      body: string;
      headRef: string;
      baseRef: string;
      headSessionId?: string | null;
      headRepositoryId?: string | null;
      draft?: boolean;
    }
  ) =>
    request<PullRequest>(repositoryPath(repositoryId, "pull-requests"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  mergeCandidate: (repositoryId: string, number: number) =>
    request<MergeCandidate | null>(
      repositoryPath(repositoryId, `pull-requests/${number}/merge-candidate`)
    ),
  setPullLock: (repositoryId: string, number: number, locked: boolean, expectedHeadOid: string) =>
    request<Pick<PullRequest, "lockedAt" | "lockedBy" | "lockedHeadOid">>(
      repositoryPath(repositoryId, `pull-requests/${number}/lock`),
      { method: "PUT", body: JSON.stringify({ locked, expectedHeadOid }) }
    ),
  updatePullRequest: (
    repositoryId: string,
    number: number,
    payload: Partial<Pick<PullRequest, "title" | "body" | "state" | "draft">>
  ) =>
    request<PullRequest>(repositoryPath(repositoryId, `pull-requests/${number}`), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  aiSummary: (repositoryId: string, number: number) =>
    request<AiSummaryState>(repositoryPath(repositoryId, `pull-requests/${number}/ai-summary`)),
  regenerateAiSummary: (repositoryId: string, number: number) =>
    request<AiSummaryState>(repositoryPath(repositoryId, `pull-requests/${number}/ai-summary`), {
      method: "POST",
    }),
  pullDiff: (repositoryId: string, number: number) =>
    request<GitComparison>(repositoryPath(repositoryId, `pull-requests/${number}/diff`)),
  mergePull: (
    repositoryId: string,
    number: number,
    payload: {
      expectedBaseOid: string;
      expectedHeadOid: string;
      method: "merge" | "squash" | "rebase";
    }
  ) =>
    request<PullRequest>(repositoryPath(repositoryId, `pull-requests/${number}/merge`), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  mergeRequirements: (
    repositoryId: string,
    number: number,
    headOid?: string,
    method?: MergeMethod
  ) => {
    const query = new URLSearchParams();
    if (headOid) query.set("headOid", headOid);
    if (method) query.set("method", method);
    return request<MergeRequirements>(
      `${repositoryPath(repositoryId, `pull-requests/${number}/merge-requirements`)}?${query}`
    );
  },
  autoMerge: (repositoryId: string, number: number) =>
    request<AutoMergeStatus>(repositoryPath(repositoryId, `pull-requests/${number}/auto-merge`)),
  enableAutoMerge: (repositoryId: string, number: number, payload: EnableAutoMergeInput) =>
    request<AutoMergeStatus>(repositoryPath(repositoryId, `pull-requests/${number}/auto-merge`), {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  disableAutoMerge: (repositoryId: string, number: number) =>
    request<AutoMergeStatus>(repositoryPath(repositoryId, `pull-requests/${number}/auto-merge`), {
      method: "DELETE",
    }),
  pullMergeQueue: (repositoryId: string, number: number) =>
    request<PullMergeQueueStatus>(
      repositoryPath(repositoryId, `pull-requests/${number}/merge-queue`)
    ),
  enqueuePull: (repositoryId: string, number: number, payload: EnableAutoMergeInput) =>
    request<PullMergeQueueStatus>(
      repositoryPath(repositoryId, `pull-requests/${number}/merge-queue`),
      { method: "POST", body: JSON.stringify(payload) }
    ),
  dequeuePull: (repositoryId: string, number: number) =>
    request<PullMergeQueueStatus>(
      repositoryPath(repositoryId, `pull-requests/${number}/merge-queue`),
      { method: "DELETE" }
    ),
  discussions: (repositoryId: string, query?: CollaborationListQuery) =>
    requestPage<Discussion>(`${repositoryPath(repositoryId, "discussions")}${queryString(query)}`),
  discussion: (repositoryId: string, number: number) =>
    request<Discussion>(repositoryPath(repositoryId, `discussions/${number}`)),
  createDiscussion: (
    repositoryId: string,
    payload: { title: string; body: string; category: Discussion["category"] }
  ) =>
    request<Discussion>(repositoryPath(repositoryId, "discussions"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateDiscussion: (
    repositoryId: string,
    number: number,
    payload: Partial<Pick<Discussion, "title" | "body" | "state" | "answerCommentId">>
  ) =>
    request<Discussion>(repositoryPath(repositoryId, `discussions/${number}`), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  wiki: (repositoryId: string) =>
    requestPage<WikiPageSummary>(repositoryPath(repositoryId, "wiki")),
  wikiPage: (repositoryId: string, slug: string) =>
    request<WikiPage>(repositoryPath(repositoryId, `wiki/${encodeURIComponent(slug)}`)),
  wikiHistory: (repositoryId: string, slug: string) =>
    requestPage<WikiPageSummary>(
      repositoryPath(repositoryId, `wiki/${encodeURIComponent(slug)}/history`)
    ),
  wikiRevision: (repositoryId: string, slug: string, revision: number) =>
    request<WikiPage>(
      repositoryPath(repositoryId, `wiki/${encodeURIComponent(slug)}/revisions/${revision}`)
    ),
  restoreWikiRevision: (
    repositoryId: string,
    slug: string,
    revision: number,
    expectedRevision: number
  ) =>
    request<WikiPage>(
      repositoryPath(repositoryId, `wiki/${encodeURIComponent(slug)}/restore/${revision}`),
      { method: "POST", body: JSON.stringify({ expectedRevision }) }
    ),
  updateWikiPage: (
    repositoryId: string,
    slug: string,
    payload: { title: string; content: string; expectedRevision?: number }
  ) =>
    request<WikiPage>(repositoryPath(repositoryId, `wiki/${encodeURIComponent(slug)}`), {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  comments: (
    repositoryId: string,
    resource: "issues" | "pull-requests" | "discussions",
    number: number
  ) => requestPage<Comment>(repositoryPath(repositoryId, `${resource}/${number}/comments`)),
  createComment: (
    repositoryId: string,
    resource: "issues" | "pull-requests" | "discussions",
    number: number,
    body: string
  ) =>
    request<Comment>(repositoryPath(repositoryId, `${resource}/${number}/comments`), {
      method: "POST",
      body: JSON.stringify({ body }),
    }),
  updateComment: (
    repositoryId: string,
    resource: "issues" | "pull-requests" | "discussions",
    number: number,
    commentId: string,
    body: string
  ) =>
    request<Comment>(
      repositoryPath(
        repositoryId,
        `${resource}/${number}/comments/${encodeURIComponent(commentId)}`
      ),
      {
        method: "PATCH",
        body: JSON.stringify({ body }),
      }
    ),
  deleteComment: (
    repositoryId: string,
    resource: "issues" | "pull-requests" | "discussions",
    number: number,
    commentId: string
  ) =>
    request(
      repositoryPath(
        repositoryId,
        `${resource}/${number}/comments/${encodeURIComponent(commentId)}`
      ),
      { method: "DELETE" },
      true
    ),
  reviews: (repositoryId: string, number: number) =>
    request<Review[]>(repositoryPath(repositoryId, `pull-requests/${number}/reviews`)),
  createReview: (
    repositoryId: string,
    number: number,
    payload: { commitOid: string; state: Review["state"]; body: string }
  ) =>
    request<Review>(repositoryPath(repositoryId, `pull-requests/${number}/reviews`), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  reviewComments: (repositoryId: string, number: number) =>
    requestPage<ReviewComment>(
      repositoryPath(repositoryId, `pull-requests/${number}/review-comments`)
    ),
  createReviewThread: (
    repositoryId: string,
    number: number,
    commitOid: string,
    draft: ReviewThreadDraft
  ) =>
    request<ReviewComment>(
      repositoryPath(repositoryId, `pull-requests/${number}/review-comments`),
      {
        method: "POST",
        body: JSON.stringify({ ...draft, commitOid }),
      }
    ),
  replyReviewThread: (
    repositoryId: string,
    number: number,
    inReplyTo: string,
    body: string,
    pending = false
  ) =>
    request<ReviewComment>(
      repositoryPath(repositoryId, `pull-requests/${number}/review-comments`),
      {
        method: "POST",
        body: JSON.stringify({ body, inReplyTo, pending }),
      }
    ),
  updateReviewComment: (repositoryId: string, number: number, commentId: string, body: string) =>
    request<ReviewComment>(
      repositoryPath(
        repositoryId,
        `pull-requests/${number}/review-comments/${encodeURIComponent(commentId)}`
      ),
      { method: "PATCH", body: JSON.stringify({ body }) }
    ),
  deleteReviewComment: (repositoryId: string, number: number, commentId: string) =>
    request(
      repositoryPath(
        repositoryId,
        `pull-requests/${number}/review-comments/${encodeURIComponent(commentId)}`
      ),
      { method: "DELETE" },
      true
    ),
  setReviewThreadResolved: (
    repositoryId: string,
    number: number,
    commentId: string,
    resolved: boolean
  ) =>
    request<ReviewComment>(
      repositoryPath(
        repositoryId,
        `pull-requests/${number}/review-comments/${encodeURIComponent(commentId)}/${resolved ? "resolve" : "unresolve"}`
      ),
      { method: "POST" }
    ),
  issueReferences: (repositoryId: string, number: number) =>
    request<IssueReferences>(repositoryPath(repositoryId, `issues/${number}/references`)),
  checks: (repositoryId: string, number: number) =>
    request<CheckRun[]>(repositoryPath(repositoryId, `pull-requests/${number}/checks`)),
  createCheck: (
    repositoryId: string,
    number: number,
    payload: {
      name: string;
      commitOid: string;
      status: CheckRun["status"];
      conclusion: CheckRun["conclusion"];
      summary: string;
      detailsUrl?: string | null;
    }
  ) =>
    request<CheckRun>(repositoryPath(repositoryId, `pull-requests/${number}/checks`), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  memory: (repositoryId: string) => request<MemoryIndex>(repositoryPath(repositoryId, "memory")),
  memoryHistory: (repositoryId: string) =>
    request<DocumentRevisionSummary[]>(repositoryPath(repositoryId, "memory/history")),
  memoryRevision: (repositoryId: string, revision: number) =>
    request<MemoryIndex>(repositoryPath(repositoryId, `memory/revisions/${revision}`)),
  putMemory: (repositoryId: string, payload: { content: string; expectedRevision: number }) =>
    request<MemoryIndex>(repositoryPath(repositoryId, "memory"), {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  tasks: (repositoryId: string, status?: TaskStatus) =>
    request<Task[]>(repositoryPath(repositoryId, `tasks${query({ status })}`)),
  taskTable: (repositoryId: string) =>
    request<TaskTable>(repositoryPath(repositoryId, "tasks/table")),
  dashboardAttention: (cursor?: string) =>
    request<DashboardAttentionPage>(`/api/forge/dashboard/attention${query({ cursor })}`),
  task: (repositoryId: string, number: number) =>
    request<TaskDetail>(repositoryPath(repositoryId, `tasks/${number}`)),
  createTask: (
    repositoryId: string,
    payload: {
      type: string;
      title: string;
      motivation: string;
      description: string;
      acceptanceCriteria: string;
    }
  ) =>
    request<TaskDetail>(repositoryPath(repositoryId, "tasks"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTask: (
    repositoryId: string,
    number: number,
    payload: Partial<
      Pick<
        Task,
        | "type"
        | "title"
        | "motivation"
        | "description"
        | "acceptanceCriteria"
        | "blockedReason"
        | "status"
      >
    > & { accepted?: true }
  ) =>
    request<TaskDetail>(repositoryPath(repositoryId, `tasks/${number}`), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  assignTask: (repositoryId: string, number: number, assignee: AssigneeRef | null) =>
    request<TaskDetail>(repositoryPath(repositoryId, `tasks/${number}/assignee`), {
      method: "PUT",
      body: JSON.stringify({ assignee }),
    }),
  taskDocument: (repositoryId: string, number: number, kind: TaskDocumentKind) =>
    request<TaskDocument>(repositoryPath(repositoryId, `tasks/${number}/documents/${kind}`)),
  taskDocumentHistory: (repositoryId: string, number: number, kind: TaskDocumentKind) =>
    request<DocumentRevisionSummary[]>(
      repositoryPath(repositoryId, `tasks/${number}/documents/${kind}/history`)
    ),
  taskDocumentRevision: (
    repositoryId: string,
    number: number,
    kind: TaskDocumentKind,
    revision: number
  ) =>
    request<TaskDocument>(
      repositoryPath(repositoryId, `tasks/${number}/documents/${kind}/revisions/${revision}`)
    ),
  putTaskDocument: (
    repositoryId: string,
    number: number,
    kind: TaskDocumentKind,
    payload: { content: string; expectedRevision: number }
  ) =>
    request<TaskDocument>(repositoryPath(repositoryId, `tasks/${number}/documents/${kind}`), {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  attachTaskLink: (
    repositoryId: string,
    number: number,
    payload: { kind: TaskLinkKind; number: number }
  ) =>
    request<TaskLink>(repositoryPath(repositoryId, `tasks/${number}/links`), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  detachTaskLink: (
    repositoryId: string,
    number: number,
    kind: TaskLinkKind,
    targetNumber: number
  ) =>
    request(
      repositoryPath(repositoryId, `tasks/${number}/links/${kind}/${targetNumber}`),
      { method: "DELETE" },
      true
    ),
  itemTask: (repositoryId: string, kind: TaskLinkKind, number: number) =>
    request<TaskReference | null>(repositoryPath(repositoryId, `tasks/link/${kind}/${number}`)),
  moveItemTask: (repositoryId: string, kind: TaskLinkKind, number: number, task: number | null) =>
    request<TaskReference | null>(repositoryPath(repositoryId, `tasks/link/${kind}/${number}`), {
      method: "PUT",
      body: JSON.stringify({ task }),
    }),
  bindTaskCommit: (repositoryId: string, number: number, payload: { oid: string; ref: string }) =>
    request<TaskCommit>(repositoryPath(repositoryId, `tasks/${number}/commits`), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  unbindTaskCommit: (repositoryId: string, number: number, oid: string) =>
    request(
      repositoryPath(repositoryId, `tasks/${number}/commits/${encodeURIComponent(oid)}`),
      { method: "DELETE" },
      true
    ),
  assigneeCandidates: (repositoryId: string) =>
    request<AssigneeCandidate[]>(repositoryPath(repositoryId, "assignee-candidates")),
  setIssueAssignees: (
    repositoryId: string,
    number: number,
    payload: { role: AssignmentRole; assignees: AssigneeRef[] }
  ) =>
    request<Issue>(repositoryPath(repositoryId, `issues/${number}/assignees`), {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  setPullAssignees: (
    repositoryId: string,
    number: number,
    payload: { role: AssignmentRole; assignees: AssigneeRef[] }
  ) =>
    request<PullRequest>(repositoryPath(repositoryId, `pull-requests/${number}/assignees`), {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  repositorySettings: (repositoryId: string) =>
    request<RepositorySettings>(repositoryPath(repositoryId, "settings")),
  updateRepositorySettings: (
    repositoryId: string,
    payload: Partial<Omit<RepositorySettings, "canManage">>
  ) =>
    request<RepositorySettingsUpdate>(repositoryPath(repositoryId, "settings"), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  repositoryCommunity: (repositoryId: string, refName: string) =>
    request<RepositoryCommunity>(`${gitPath(repositoryId, "community")}${query({ ref: refName })}`),
  branchRules: (repositoryId: string) =>
    request<BranchProtectionRule[]>(repositoryPath(repositoryId, "branch-rules")),
  createBranchRule: (repositoryId: string, payload: BranchProtectionInput) =>
    request<BranchProtectionRule>(repositoryPath(repositoryId, "branch-rules"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateBranchRule: (repositoryId: string, ruleId: string, payload: BranchProtectionInput) =>
    request<BranchProtectionRule>(
      repositoryPath(repositoryId, `branch-rules/${encodeURIComponent(ruleId)}`),
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    ),
  deleteBranchRule: (repositoryId: string, ruleId: string) =>
    request(
      repositoryPath(repositoryId, `branch-rules/${encodeURIComponent(ruleId)}`),
      { method: "DELETE" },
      true
    ),
  repositoryCollaborators: (repositoryId: string) =>
    request<RepositoryCollaborator[]>(repositoryPath(repositoryId, "collaborators")),
  inviteRepositoryCollaborator: (
    repositoryId: string,
    payload: InviteePayload & { role: RepositoryRole }
  ) =>
    request<CreatedInvitation>(repositoryPath(repositoryId, "invitations"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  repositoryInvitations: (repositoryId: string) =>
    request<Invitation[]>(repositoryPath(repositoryId, "invitations")),
  cancelRepositoryInvitation: (repositoryId: string, id: string) =>
    request(repositoryPath(repositoryId, `invitations/${encodeURIComponent(id)}`), {
      method: "DELETE",
    }),
  updateRepositoryCollaborator: (repositoryId: string, userId: string, role: RepositoryRole) =>
    request<RepositoryCollaborator>(
      repositoryPath(repositoryId, `collaborators/${encodeURIComponent(userId)}`),
      { method: "PATCH", body: JSON.stringify({ role }) }
    ),
  repositoryAuditLog: (repositoryId: string, cursor?: string) =>
    request<AuditPage>(`${repositoryPath(repositoryId, "audit-log")}${query({ cursor })}`),
  deleteRepositoryCollaborator: (repositoryId: string, userId: string) =>
    request<CollaboratorRemoval>(
      repositoryPath(repositoryId, `collaborators/${encodeURIComponent(userId)}`),
      { method: "DELETE" }
    ),
  notifications: (
    filters: Partial<
      Pick<ListNotificationsQuery, "repositoryId" | "reason" | "before" | "limit">
    > & {
      unread?: boolean;
    }
  ) =>
    request<NotificationPage>(
      `/api/forge/notifications${query({
        unread: filters.unread ? "true" : undefined,
        repositoryId: filters.repositoryId,
        reason: filters.reason,
        before: filters.before,
        limit: filters.limit,
      })}`
    ),
  notificationUnreadCount: () =>
    request<NotificationUnreadCount>("/api/forge/notifications/unread-count"),
  markNotificationsRead: (payload: MarkNotificationsReadInput) =>
    request<{ updated: number }>("/api/forge/notifications/read", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  notificationPreferences: () =>
    request<NotificationPreferences>("/api/forge/notification-preferences"),
  saveNotificationPreferences: (payload: NotificationPreferences) =>
    request<NotificationPreferences>("/api/forge/notification-preferences", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  pagesSettings: (repositoryId: string) =>
    request<PagesSettings>(repositoryPath(repositoryId, "pages")),
  updatePages: (repositoryId: string, payload: UpdatePagesInput) =>
    request<PagesSettings>(repositoryPath(repositoryId, "pages"), {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  repositoryWebhooks: (repositoryId: string) =>
    request<RepositoryWebhook[]>(repositoryPath(repositoryId, "webhooks")),
  githubSyncState: (repositoryId: string) =>
    request<GitHubSyncState>(repositoryPath(repositoryId, "github-sync")),
  checkGitHubSync: (repositoryId: string) =>
    request<GitHubSyncCheck>(repositoryPath(repositoryId, "github-sync/check")),
  saveGitHubSync: (repositoryId: string, payload: GitHubSyncInput) =>
    request<GitHubSyncState>(repositoryPath(repositoryId, "github-sync"), {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  setGitHubSyncEnabled: (repositoryId: string, enabled: boolean) =>
    request<GitHubSyncState>(repositoryPath(repositoryId, "github-sync"), {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  setGitHubRunnerEnabled: (repositoryId: string, enabled: boolean) =>
    request<GitHubSyncState>(repositoryPath(repositoryId, "github-sync/runner"), {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  disconnectGitHubSync: (repositoryId: string) =>
    request<GitHubSyncState>(repositoryPath(repositoryId, "github-sync"), { method: "DELETE" }),
  reconcileGitHubSync: (repositoryId: string) =>
    request<GitHubSyncState>(repositoryPath(repositoryId, "github-sync/reconcile"), {
      method: "POST",
    }),
  retryGitHubSyncJob: (repositoryId: string, jobId: string) =>
    request<GitHubSyncState>(
      repositoryPath(repositoryId, `github-sync/jobs/${encodeURIComponent(jobId)}/retry`),
      { method: "POST" }
    ),
  createRepositoryWebhook: (repositoryId: string, payload: CreateRepositoryWebhookInput) =>
    request<SavedRepositoryWebhook>(repositoryPath(repositoryId, "webhooks"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateRepositoryWebhook: (
    repositoryId: string,
    webhookId: string,
    payload: UpdateRepositoryWebhookInput
  ) =>
    request<SavedRepositoryWebhook>(
      repositoryPath(repositoryId, `webhooks/${encodeURIComponent(webhookId)}`),
      { method: "PATCH", body: JSON.stringify(payload) }
    ),
  deleteRepositoryWebhook: (repositoryId: string, webhookId: string) =>
    request<{ deleted: boolean }>(
      repositoryPath(repositoryId, `webhooks/${encodeURIComponent(webhookId)}`),
      { method: "DELETE" }
    ),
  pingRepositoryWebhook: (repositoryId: string, webhookId: string) =>
    request<RepositoryWebhookDelivery>(
      repositoryPath(repositoryId, `webhooks/${encodeURIComponent(webhookId)}/ping`),
      { method: "POST" }
    ),
  repositoryWebhookDeliveries: (repositoryId: string, webhookId: string) =>
    request<RepositoryWebhookDelivery[]>(
      repositoryPath(repositoryId, `webhooks/${encodeURIComponent(webhookId)}/deliveries`)
    ),
  repositoryWebhookDelivery: (repositoryId: string, webhookId: string, deliveryId: string) =>
    request<RepositoryWebhookDeliveryDetail>(
      repositoryPath(
        repositoryId,
        `webhooks/${encodeURIComponent(webhookId)}/deliveries/${encodeURIComponent(deliveryId)}`
      )
    ),
  redeliverRepositoryWebhook: (repositoryId: string, webhookId: string, deliveryId: string) =>
    request<RepositoryWebhookDelivery>(
      repositoryPath(
        repositoryId,
        `webhooks/${encodeURIComponent(webhookId)}/deliveries/${encodeURIComponent(deliveryId)}/redeliveries`
      ),
      { method: "POST" }
    ),
  actionWorkflows: (repositoryId: string, ref: string, oid?: string) =>
    request<{ oid: string; workflows: ActionWorkflowFile[] }>(
      `${actionsRepositoryPath(repositoryId, "workflows")}${query({ ref, oid })}`
    ),
  actionRuns: (repositoryId: string) =>
    request<ActionRunSummary[]>(actionsRepositoryPath(repositoryId, "runs")),
  actionRun: (runId: string) =>
    request<ActionRun>(`/api/actions/runs/${encodeURIComponent(runId)}`),
  startActionRun: (repositoryId: string, input: CreateActionRunInput) =>
    request<ActionRunSummary>(actionsRepositoryPath(repositoryId, "runs"), {
      method: "POST",
      body: JSON.stringify(input),
    }),
  cancelActionRun: (runId: string) =>
    request<ActionRun>(`/api/actions/runs/${encodeURIComponent(runId)}/cancel`, {
      method: "POST",
    }),
  retrySigningRun: (runId: string) =>
    request<SigningRequest>(`/api/actions/runs/${encodeURIComponent(runId)}/retry`, {
      method: "POST",
    }),
  agents: () => request<Agent[]>("/api/auth/agents"),
  agent: (id: string) => request<Agent>(`/api/auth/agents/${encodeURIComponent(id)}`),
  updateAgent: (
    id: string,
    payload: Partial<
      Pick<Agent, "handle" | "name" | "description" | "profilePublic" | "deliveryMode">
    >
  ) =>
    request<Agent>(`/api/auth/agents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  agentFeedStatus: (id: string) =>
    request<AgentFeedStatus>(`/api/forge/agents/${encodeURIComponent(id)}/event-feed`),
  agentProfile: (owner: string, handle: string) =>
    request<AgentProfile>(
      `/api/auth/agent-profiles/${encodeURIComponent(owner)}/${encodeURIComponent(handle)}`
    ),
  agentWebhook: (id: string) =>
    request<(AgentWebhookSettings & { configured: true; updatedAt: number }) | null>(
      `/api/auth/agents/${encodeURIComponent(id)}/webhook`
    ),
  saveAgentWebhook: (id: string, payload: AgentWebhookSettings, rotateSecret = false) =>
    request<AgentWebhookSettings & { configured: true; secret: string | null }>(
      `/api/auth/agents/${encodeURIComponent(id)}/webhook`,
      { method: "PUT", body: JSON.stringify({ ...payload, rotateSecret }) }
    ),
  testAgentWebhook: (id: string) =>
    request<AgentWebhookDelivery>(`/api/auth/agents/${encodeURIComponent(id)}/webhook/test`, {
      method: "POST",
      body: "{}",
    }),
  agentWebhookDeliveries: (id: string) =>
    request<AgentWebhookDelivery[]>(
      `/api/auth/agents/${encodeURIComponent(id)}/webhook/deliveries`
    ),
  retryAgentWebhookDelivery: (id: string, deliveryId: string) =>
    request<AgentWebhookDelivery>(
      `/api/auth/agents/${encodeURIComponent(id)}/webhook/deliveries/${encodeURIComponent(deliveryId)}/retry`,
      { method: "POST", body: "{}" }
    ),
  createAgent: (payload: { handle?: string; name: string; description: string }) =>
    request<Agent>("/api/auth/agents", { method: "POST", body: JSON.stringify(payload) }),
  disableAgent: (id: string) =>
    request(`/api/auth/agents/${encodeURIComponent(id)}`, { method: "DELETE" }, true),
  agentSessions: (id: string) =>
    request<AgentSession[]>(`/api/auth/agents/${encodeURIComponent(id)}/sessions`),
  createAgentSession: (
    id: string,
    payload: {
      repositoryId: string;
      baseRef: string;
      permission: "read" | "write";
      ttlSeconds: number;
    }
  ) =>
    request<CreatedAgentSession>(`/api/auth/agents/${encodeURIComponent(id)}/sessions`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  revokeAgentSession: (id: string, sessionId: string) =>
    request(
      `/api/auth/agents/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
      true
    ),
  renewAgentSession: (id: string, sessionId: string, ttlSeconds: number) =>
    request<RenewedAgentSession>(
      `/api/auth/agents/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}/renew`,
      { method: "POST", body: JSON.stringify({ ttlSeconds }) }
    ),
  repositorySessions: (repositoryId: string) =>
    request<AgentSession[]>(`/api/auth/sessions${query({ repositoryId })}`),
  deployPlan: (repositoryId: string, ref: string) =>
    request<DeployPlan>(deployPath("plan", repositoryId, ref)),
  deploySession: (
    repositoryId: string,
    ref: string,
    payload: { token: string; manifestDigest: string }
  ) =>
    request<DeploySession>(deployPath("session", repositoryId, ref), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  endDeploySession: (repositoryId: string, ref: string) =>
    request<{ cleared: boolean }>(deployPath("session", repositoryId, ref), { method: "DELETE" }),
  deployAccount: (
    repositoryId: string,
    ref: string,
    payload: { accountId: string; nonce: string }
  ) =>
    request<unknown>(deployPath("account", repositoryId, ref), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deployResources: (
    repositoryId: string,
    ref: string,
    payload: { nonce: string; resourceNames: Record<string, string> }
  ) =>
    request<{ resources: DeployResourceAvailability[] }>(
      deployPath("resources", repositoryId, ref),
      { method: "POST", body: JSON.stringify(payload) }
    ),
  deployStep: <T>(
    step: "provision" | "migrate" | "deploy",
    repositoryId: string,
    ref: string,
    payload: {
      nonce: string;
      resourceNames?: Record<string, string>;
      workerName?: string;
      confirmDigest?: string;
    }
  ) =>
    request<T>(deployPath(step, repositoryId, ref), {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

import { z } from "zod";
import {
  SIGNING_APPLE_CREDENTIAL_KINDS,
  SigningAppleTeamStatusSchema,
  SigningApplicationEntrySchema,
  SigningProfileSchema,
  SigningTrustedSourcesSchema,
  SIGNING_IPA_MAX_BYTES,
  type SigningProfile,
  type SigningAppleCredentialKind,
  type SigningAppleTeamSettings,
  type SigningAppleTeamStatus,
  type SigningApplication,
  type SigningApplicationEntry,
  type SigningTrustedSources,
} from "../../../../packages/contracts/src/signing";
import { provisioningProfileSchema } from "../../../../packages/contracts/signing-native.mjs";
import type { TrustedUser } from "../../../../packages/contracts/src/index";
import { createLogger } from "../../../../src/worker/common/logger";
import { WorkflowValidationError } from "../workflow";
import { provisionIosDevelopmentProfiles } from "./apple-connect";
import { pkcs12LeafCertificate } from "./remote-keys";
import {
  MAX_APPLE_PROFILES,
  appleTeamSettings,
  approveSigningProfileDocument,
  digest,
  githubJson,
  githubRunSchema,
  openEnvelope,
  readProfile,
  readRunnerWorkflow,
  sealEnvelope,
  sourceTokenAccount,
  storedSourceCredential,
  teamCredentialAad,
  teamCredentialSchemas,
  verifyGitHubOidcToken,
} from "./services";
import type { SigningEnv } from "./types";

export const MAX_TRUSTED_SOURCES = 64;
export const MAX_PENDING_APPLICATIONS = 32;
const MAX_PENDING_PER_SOURCE = 8;
const MAX_PROFILE_SCAN = 256;
const MAX_DECIDED_APPLICATIONS = 20;

export class ApplicationError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string
  ) {
    super(code);
  }
}

const logger = (env: SigningEnv) =>
  createLogger(env.LOG_LEVEL, { service: "actions-signing-applications" });

const githubId = /^[1-9]\d*$/;
const githubFullName = /^[\w.-]+\/[\w.-]+$/;
const sourceWorkflowPath = /^\.github\/workflows\/[\w.-]+\.ya?ml$/;
const githubRepositorySchema = z
  .object({
    id: z.number().int().positive(),
    full_name: z.string().regex(githubFullName),
    default_branch: z.string().min(1).max(256),
    owner: z.object({ id: z.number().int().positive() }).passthrough(),
  })
  .passthrough();
const runIdentitySchema = z
  .object({
    repository_id: z.string().regex(githubId),
    repository: z.string().regex(githubFullName),
    repository_owner_id: z.string().regex(githubId),
    actor_id: z.string().regex(githubId),
    ref: z.string().min(1).max(256),
    event_name: z.string().min(1).max(64),
    workflow_ref: z.string().min(1).max(512),
    sha: z.string().regex(/^[a-f0-9]{40}$/),
    run_id: z.string().regex(githubId),
    run_attempt: z.literal("1"),
  })
  .passthrough();

export const appleProfilesUploadSchema = z
  .object({
    profiles: z
      .record(
        SigningAppleTeamStatusSchema.shape.profiles.element.shape.bundleId,
        provisioningProfileSchema
      )
      .refine((profiles) => {
        const count = Object.keys(profiles).length;
        return count >= 1 && count <= 16;
      }),
  })
  .strict();

export const appleProfileRemoveSchema = z
  .object({ bundleId: SigningAppleTeamStatusSchema.shape.profiles.element.shape.bundleId })
  .strict();

async function githubRepository(env: SigningEnv, token: string, fullName: string) {
  try {
    return githubRepositorySchema.parse(await githubJson(token, `/repos/${fullName}`));
  } catch {
    logger(env).warn("signing-application:github-repository-unavailable");
    throw new ApplicationError(
      503,
      "signing_source_unavailable",
      "The source repository could not be read with the saved GitHub token."
    );
  }
}

async function sourceToken(env: SigningEnv, ownerId: string, repositoryId: string) {
  const token = await storedSourceCredential(env, ownerId, repositoryId);
  if (!token)
    throw new ApplicationError(
      409,
      "signing_source_credential_missing",
      "Save a GitHub source token before using signing applications."
    );
  return token;
}

export async function trustedSources(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string
): Promise<SigningTrustedSources> {
  const account = await sourceTokenAccount(env, ownerId, repositoryId);
  const rows = await env.DB.prepare(
    `SELECT github_repository_id,full_name,added_at FROM actions_signing_trusted_sources WHERE owner_id=? AND repository_id=? ORDER BY added_at,full_name LIMIT ?`
  )
    .bind(ownerId, repositoryId, MAX_TRUSTED_SOURCES)
    .all<{ github_repository_id: string; full_name: string; added_at: number }>();
  return SigningTrustedSourcesSchema.parse({
    own: account.githubUserId ? { githubUserId: account.githubUserId, login: account.login } : null,
    repositories: (rows.results ?? []).map((row) => ({
      githubRepositoryId: row.github_repository_id,
      fullName: row.full_name,
      addedAt: row.added_at,
    })),
  });
}

export async function addTrustedSource(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  fullName: string
): Promise<SigningTrustedSources> {
  const token = await sourceToken(env, ownerId, repositoryId);
  const repository = await githubRepository(env, token, fullName);
  const existing = await env.DB.prepare(
    `SELECT COUNT(*) AS total,SUM(github_repository_id=?) AS same FROM actions_signing_trusted_sources WHERE owner_id=? AND repository_id=?`
  )
    .bind(String(repository.id), ownerId, repositoryId)
    .first<{ total: number; same: number | null }>();
  if (!existing?.same && (existing?.total ?? 0) >= MAX_TRUSTED_SOURCES)
    throw new ApplicationError(
      409,
      "signing_trusted_source_limit",
      "The trusted repository limit is reached."
    );
  await env.DB.prepare(
    `INSERT INTO actions_signing_trusted_sources(owner_id,repository_id,github_repository_id,full_name,added_at) VALUES(?,?,?,?,?)
    ON CONFLICT(owner_id,repository_id,github_repository_id) DO UPDATE SET full_name=excluded.full_name`
  )
    .bind(ownerId, repositoryId, String(repository.id), repository.full_name, Date.now())
    .run();
  return trustedSources(env, ownerId, repositoryId);
}

export async function removeTrustedSource(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  githubRepositoryId: string
): Promise<SigningTrustedSources> {
  await env.DB.prepare(
    `DELETE FROM actions_signing_trusted_sources WHERE owner_id=? AND repository_id=? AND github_repository_id=?`
  )
    .bind(ownerId, repositoryId, githubRepositoryId)
    .run();
  return trustedSources(env, ownerId, repositoryId);
}

export async function appleTeamStatus(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string
): Promise<SigningAppleTeamStatus> {
  const credentials = await env.DB.prepare(
    `SELECT kind,updated_at FROM actions_signing_team_credentials WHERE owner_id=? AND repository_id=?`
  )
    .bind(ownerId, repositoryId)
    .all<{ kind: string; updated_at: number }>();
  const profiles = await env.DB.prepare(
    `SELECT bundle_id,source,expires_at,updated_at FROM actions_signing_apple_profiles WHERE owner_id=? AND repository_id=? ORDER BY bundle_id LIMIT ?`
  )
    .bind(ownerId, repositoryId, MAX_APPLE_PROFILES)
    .all<{ bundle_id: string; source: string; expires_at: number | null; updated_at: number }>();
  const updated = new Map((credentials.results ?? []).map((row) => [row.kind, row.updated_at]));
  return SigningAppleTeamStatusSchema.parse({
    settings: await appleTeamSettings(env, ownerId, repositoryId),
    credentials: SIGNING_APPLE_CREDENTIAL_KINDS.map((kind) => ({
      kind,
      configured: updated.has(kind),
      updatedAt: updated.get(kind) ?? null,
    })),
    profiles: (profiles.results ?? []).map((row) => ({
      bundleId: row.bundle_id,
      source: row.source,
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
    })),
  });
}

function workflowFailure(error: unknown): ApplicationError | null {
  const message = error instanceof Error ? error.message : "";
  return error instanceof WorkflowValidationError ||
    message === "signing_workflow_not_found" ||
    message === "signing_workflow_invalid"
    ? new ApplicationError(
        422,
        "signing_apple_team_workflow_invalid",
        "The signing workflow is missing or is not a valid single-job signing workflow."
      )
    : null;
}

export async function saveAppleTeamSettings(
  env: SigningEnv,
  user: TrustedUser,
  repositoryId: string,
  settings: SigningAppleTeamSettings
): Promise<SigningAppleTeamStatus> {
  for (const platform of ["ios", "macos"] as const) {
    const workflow = settings[platform];
    if (!workflow) continue;
    try {
      await readRunnerWorkflow(
        env,
        user,
        repositoryId,
        workflow.workflowOid,
        workflow.workflowPath
      );
    } catch (error) {
      throw (
        workflowFailure(error) ??
        (error instanceof z.ZodError
          ? new ApplicationError(
              422,
              "signing_apple_team_workflow_invalid",
              "The signing workflow is missing or is not a valid single-job signing workflow."
            )
          : error)
      );
    }
  }
  await env.DB.prepare(
    `INSERT INTO actions_signing_apple_team(owner_id,repository_id,settings_json,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(owner_id,repository_id) DO UPDATE SET settings_json=excluded.settings_json,updated_at=excluded.updated_at`
  )
    .bind(user.id, repositoryId, JSON.stringify(settings), Date.now())
    .run();
  return appleTeamStatus(env, user.id, repositoryId);
}

export async function installTeamCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kind: SigningAppleCredentialKind,
  value: unknown
): Promise<void> {
  const safe = teamCredentialSchemas[kind].parse(value);
  const envelope = await sealEnvelope(env, safe, teamCredentialAad(ownerId, repositoryId, kind));
  await env.DB.prepare(
    `INSERT INTO actions_signing_team_credentials(owner_id,repository_id,kind,ciphertext,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(owner_id,repository_id,kind) DO UPDATE SET ciphertext=excluded.ciphertext,updated_at=excluded.updated_at`
  )
    .bind(ownerId, repositoryId, kind, envelope, Date.now())
    .run();
}

const TEAM_CREDENTIAL_SOURCE = {
  "apple-development": "ios",
  "apple-developer-id": "macos",
  "apple-connect": "macos",
} as const satisfies Record<SigningAppleCredentialKind, string>;

/** Copies the matching part of an approved profile's own credentials into the team storage, without exposing it. */
export async function importTeamCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kind: SigningAppleCredentialKind,
  profileName: string
): Promise<void> {
  const platform = TEAM_CREDENTIAL_SOURCE[kind];
  const [profile, settings] = await Promise.all([
    readProfile(env, ownerId, repositoryId, profileName),
    appleTeamSettings(env, ownerId, repositoryId),
  ]);
  if (!profile || profile.platform !== platform)
    throw new ApplicationError(
      404,
      "signing_profile_not_found",
      "No approved profile of that platform has this name."
    );
  if (!settings || profile.policy.teamId !== settings.teamId)
    throw new ApplicationError(
      409,
      "signing_profile_team_mismatch",
      "The profile does not belong to the saved Apple team."
    );
  const row = await env.DB.prepare(
    `SELECT ciphertext FROM actions_signing_credentials WHERE owner_id=? AND repository_id=? AND profile_revision=? AND platform=?`
  )
    .bind(ownerId, repositoryId, profile.revision, platform)
    .first<{ ciphertext: string }>();
  if (!row)
    throw new ApplicationError(
      409,
      "signing_profile_credentials_missing",
      "The profile has no credentials installed."
    );
  const stored = z
    .object({
      certificate_p12: z.string(),
      certificate_password: z.string(),
      notarization: z.unknown().optional(),
    })
    .parse(
      await openEnvelope(
        env,
        row.ciphertext,
        `${ownerId}:${repositoryId}:${profile.revision}:${platform}`
      )
    );
  const value =
    kind === "apple-connect"
      ? stored.notarization
      : kind === "apple-development"
        ? {
            certificate_p12: stored.certificate_p12,
            certificate_password: stored.certificate_password,
          }
        : stored;
  await installTeamCredential(env, ownerId, repositoryId, kind, value);
}

export async function removeTeamCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kind: SigningAppleCredentialKind
): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM actions_signing_team_credentials WHERE owner_id=? AND repository_id=? AND kind=?`
  )
    .bind(ownerId, repositoryId, kind)
    .run();
}

async function readTeamCredential<T>(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kind: SigningAppleCredentialKind,
  schema: z.ZodType<T>
): Promise<T | null> {
  const row = await env.DB.prepare(
    `SELECT ciphertext FROM actions_signing_team_credentials WHERE owner_id=? AND repository_id=? AND kind=?`
  )
    .bind(ownerId, repositoryId, kind)
    .first<{ ciphertext: string }>();
  if (!row) return null;
  return schema.parse(
    await openEnvelope(env, row.ciphertext, teamCredentialAad(ownerId, repositoryId, kind))
  );
}

export async function uploadAppleProfiles(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  profiles: Record<string, string>
): Promise<SigningAppleTeamStatus> {
  const bundleIds = Object.keys(profiles);
  const known = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM actions_signing_apple_profiles WHERE owner_id=? AND repository_id=? AND bundle_id NOT IN (${bundleIds.map(() => "?").join(",")})`
  )
    .bind(ownerId, repositoryId, ...bundleIds)
    .first<{ total: number }>();
  if ((known?.total ?? 0) + bundleIds.length > MAX_APPLE_PROFILES)
    throw new ApplicationError(
      409,
      "signing_apple_profile_limit",
      "The stored provisioning profile limit is reached."
    );
  const now = Date.now();
  await env.DB.batch(
    bundleIds.map((bundleId) =>
      env.DB.prepare(
        `INSERT INTO actions_signing_apple_profiles(owner_id,repository_id,bundle_id,profile,source,expires_at,updated_at) VALUES(?,?,?,?,'upload',NULL,?)
        ON CONFLICT(owner_id,repository_id,bundle_id) DO UPDATE SET profile=excluded.profile,source='upload',expires_at=NULL,updated_at=excluded.updated_at`
      ).bind(ownerId, repositoryId, bundleId, profiles[bundleId]!, now)
    )
  );
  return appleTeamStatus(env, ownerId, repositoryId);
}

export async function removeAppleProfile(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  bundleId: string
): Promise<SigningAppleTeamStatus> {
  await env.DB.prepare(
    `DELETE FROM actions_signing_apple_profiles WHERE owner_id=? AND repository_id=? AND bundle_id=?`
  )
    .bind(ownerId, repositoryId, bundleId)
    .run();
  return appleTeamStatus(env, ownerId, repositoryId);
}

interface ApplicationRow {
  id: string;
  name: string;
  digest: string;
  application_json: string;
  source_json: string;
  trust: string;
  state: string;
  profile_revision: string | null;
  provision_state: string | null;
  provision_detail: string | null;
  created_at: number;
  decided_at: number | null;
}

const applicationColumns = `id,name,digest,application_json,source_json,trust,state,profile_revision,provision_state,provision_detail,created_at,decided_at`;

function applicationEntry(row: ApplicationRow): SigningApplicationEntry | null {
  try {
    return SigningApplicationEntrySchema.parse({
      id: row.id,
      state: row.state,
      trust: row.trust,
      application: JSON.parse(row.application_json),
      source: JSON.parse(row.source_json),
      createdAt: row.created_at,
      decidedAt: row.decided_at,
      profileRevision: row.profile_revision,
      provision: row.provision_state
        ? { state: row.provision_state, detail: row.provision_detail ?? "" }
        : null,
    });
  } catch {
    return null;
  }
}

const entries = (rows: ApplicationRow[] | undefined) =>
  (rows ?? []).flatMap((row) => applicationEntry(row) ?? []);

async function applicationRow(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  id: string
): Promise<ApplicationRow | null> {
  return env.DB.prepare(
    `SELECT ${applicationColumns} FROM actions_signing_applications WHERE id=? AND owner_id=? AND repository_id=?`
  )
    .bind(id, ownerId, repositoryId)
    .first<ApplicationRow>();
}

async function requireApplication(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  id: string
): Promise<{ row: ApplicationRow; entry: SigningApplicationEntry }> {
  const row = await applicationRow(env, ownerId, repositoryId, id);
  const entry = row ? applicationEntry(row) : null;
  if (!row || !entry)
    throw new ApplicationError(404, "not_found", "The signing application was not found.");
  return { row, entry };
}

export async function listApplications(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string
): Promise<SigningApplicationEntry[]> {
  const pending = await env.DB.prepare(
    `SELECT ${applicationColumns} FROM actions_signing_applications WHERE owner_id=? AND repository_id=? AND state='pending' ORDER BY created_at DESC LIMIT ?`
  )
    .bind(ownerId, repositoryId, MAX_PENDING_APPLICATIONS)
    .all<ApplicationRow>();
  const decided = await env.DB.prepare(
    `SELECT ${applicationColumns} FROM actions_signing_applications WHERE owner_id=? AND repository_id=? AND state<>'pending' ORDER BY decided_at DESC,created_at DESC LIMIT ?`
  )
    .bind(ownerId, repositoryId, MAX_DECIDED_APPLICATIONS)
    .all<ApplicationRow>();
  return [...entries(pending.results), ...entries(decided.results)];
}

async function activeRevision(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  name: string
): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT revision FROM actions_signing_profiles WHERE owner_id=? AND repository_id=? AND name=? AND revoked_at IS NULL`
  )
    .bind(ownerId, repositoryId, name)
    .first<{ revision: string }>();
  return row?.revision ?? null;
}

/** An active profile may be replaced only by an application from the repository that created it. */
async function assertNameAvailable(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  name: string,
  sourceRepositoryId: string
): Promise<void> {
  const active = await activeRevision(env, ownerId, repositoryId, name);
  if (!active) return;
  const owned = await env.DB.prepare(
    `SELECT 1 AS owned FROM actions_signing_applications WHERE owner_id=? AND repository_id=? AND name=? AND state='approved' AND profile_revision=? AND json_extract(source_json,'$.repositoryId')=?`
  )
    .bind(ownerId, repositoryId, name, active, sourceRepositoryId)
    .first<{ owned: number }>();
  if (!owned) throw nameTaken();
}

const nameTaken = () =>
  new ApplicationError(
    409,
    "signing_profile_name_taken",
    "A signing profile with this name already exists."
  );

/** Bundle identifiers belong to the source repositories of the profile that already uses them. */
async function assertBundlesAvailable(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  application: SigningApplication,
  sourceRepositoryId: string
): Promise<void> {
  const rows = await env.DB.prepare(
    `SELECT profile_json FROM actions_signing_profiles WHERE owner_id=? AND repository_id=? AND revoked_at IS NULL LIMIT ?`
  )
    .bind(ownerId, repositoryId, MAX_PROFILE_SCAN)
    .all<{ profile_json: string }>();
  const identifiers = [
    application.ios?.bundle_id,
    application.macos?.bundle_id,
    ...(application.bundles?.map((bundle) => bundle.identifier) ?? []),
  ].filter((identifier) => identifier !== undefined);
  for (const row of rows.results ?? []) {
    let other: ReturnType<typeof SigningProfileSchema.safeParse>;
    try {
      other = SigningProfileSchema.safeParse(JSON.parse(row.profile_json));
    } catch {
      continue;
    }
    if (!other.success) continue;
    const { sourceRepositories, project } = other.data.policy;
    if (sourceRepositories.some((repository) => repository.id === sourceRepositoryId)) continue;
    const iosBundle = project.ios?.bundle_id;
    const used = [iosBundle, project.macos?.bundle_id];
    if (
      identifiers.some(
        (identifier) =>
          used.includes(identifier) || (iosBundle && identifier.startsWith(`${iosBundle}.`))
      )
    )
      throw new ApplicationError(
        409,
        "signing_application_bundle_taken",
        "A bundle identifier of this application belongs to another signing profile."
      );
  }
}

const notCurrent = () =>
  new ApplicationError(
    409,
    "signing_application_not_current",
    "Only the application behind the active profile can be provisioned."
  );

const notTrusted = () =>
  new ApplicationError(
    403,
    "signing_application_source_not_trusted",
    "The source repository is not trusted for signing applications."
  );

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export interface ApplyInput {
  readonly ownerId: string;
  readonly repositoryId: string;
  readonly application: SigningApplication;
  readonly runIdentity: string | null;
  readonly audience: string;
}

/** Verifies the asking workflow run and records, or re-returns, the owner's pending application. */
export async function applySigningApplication(
  env: SigningEnv,
  input: ApplyInput
): Promise<{ entry: SigningApplicationEntry; created: boolean }> {
  const { ownerId, repositoryId, application } = input;
  const log = logger(env);
  const rejected = (code: string, detail: string, status = 422) => {
    log.warn("signing-application:rejected", { code });
    return new ApplicationError(status, code, detail);
  };
  if (!input.runIdentity || input.runIdentity.length > 16_384)
    throw rejected("signing_application_identity_missing", "A GitHub run identity is required.");
  const verified = await verifyGitHubOidcToken(input.runIdentity, input.audience);
  if (!verified.ok && verified.unavailable) {
    log.warn("signing-application:identity-unavailable", { detail: verified.detail });
    throw new ApplicationError(
      503,
      "signing_source_unavailable",
      "The GitHub run identity could not be verified right now."
    );
  }
  if (!verified.ok) {
    log.warn("signing-application:identity-invalid", { detail: verified.detail });
    throw new ApplicationError(
      422,
      "signing_application_identity_invalid",
      "The GitHub run identity is not valid."
    );
  }
  const parsedClaims = runIdentitySchema.safeParse(verified.payload);
  if (!parsedClaims.success)
    throw rejected("signing_application_identity_invalid", "The GitHub run identity is not valid.");
  const claims = parsedClaims.data;

  const separator = claims.workflow_ref.indexOf("@");
  const reference = separator < 0 ? "" : claims.workflow_ref.slice(0, separator);
  const prefix = `${claims.repository}/`;
  const workflowPath = reference.toLowerCase().startsWith(prefix.toLowerCase())
    ? reference.slice(prefix.length)
    : "";
  if (!sourceWorkflowPath.test(workflowPath))
    throw rejected(
      "signing_application_workflow_invalid",
      "The application must run from a workflow in .github/workflows."
    );

  const token = await sourceToken(env, ownerId, repositoryId);
  const account = await sourceTokenAccount(env, ownerId, repositoryId);
  let trust: "own" | "authorized" | null =
    account.githubUserId && account.githubUserId === claims.repository_owner_id ? "own" : null;
  if (!trust) {
    const trusted = await env.DB.prepare(
      `SELECT 1 AS trusted FROM actions_signing_trusted_sources WHERE owner_id=? AND repository_id=? AND github_repository_id=?`
    )
      .bind(ownerId, repositoryId, claims.repository_id)
      .first<{ trusted: number }>();
    trust = trusted ? "authorized" : null;
  }
  if (!trust) {
    log.warn("signing-application:not-trusted");
    throw notTrusted();
  }
  if (!application.events.some((event) => event === claims.event_name))
    throw rejected(
      "signing_application_event_not_allowed",
      "The workflow event is not listed by the application."
    );

  const repository = await githubRepository(env, token, claims.repository);
  if (
    String(repository.id) !== claims.repository_id ||
    String(repository.owner.id) !== claims.repository_owner_id ||
    repository.full_name.toLowerCase() !== claims.repository.toLowerCase()
  )
    throw rejected(
      "signing_application_source_not_allowed",
      "The run does not belong to the claimed repository."
    );
  if (claims.ref !== `refs/heads/${repository.default_branch}`)
    throw rejected(
      "signing_application_source_not_allowed",
      "Applications must come from the default branch."
    );
  let run: z.infer<typeof githubRunSchema>;
  try {
    run = githubRunSchema.parse(
      await githubJson(
        token,
        `/repos/${repository.full_name}/actions/runs/${encodeURIComponent(claims.run_id)}`
      )
    );
  } catch {
    log.warn("signing-application:run-unavailable");
    throw new ApplicationError(
      503,
      "signing_source_unavailable",
      "The source run could not be read with the saved GitHub token."
    );
  }
  if (
    String(run.repository.id) !== claims.repository_id ||
    run.status === "completed" ||
    run.head_sha !== claims.sha ||
    String(run.actor.id) !== claims.actor_id ||
    run.path.split("@")[0] !== workflowPath
  )
    throw rejected(
      "signing_application_source_not_allowed",
      "The run does not match the verified identity."
    );

  await assertNameAvailable(env, ownerId, repositoryId, application.name, claims.repository_id);
  await assertBundlesAvailable(env, ownerId, repositoryId, application, claims.repository_id);
  const pendingForName = await env.DB.prepare(
    `SELECT json_extract(source_json,'$.repositoryId') AS source_repository FROM actions_signing_applications WHERE owner_id=? AND repository_id=? AND name=? AND state='pending'`
  )
    .bind(ownerId, repositoryId, application.name)
    .first<{ source_repository: string }>();
  if (pendingForName && pendingForName.source_repository !== claims.repository_id)
    throw nameTaken();

  const source = SigningApplicationEntrySchema.shape.source.parse({
    repositoryId: claims.repository_id,
    fullName: repository.full_name,
    workflowPath,
    actorIds: [
      ...new Set([
        Number(claims.actor_id),
        ...(trust === "own" && account.githubUserId ? [Number(account.githubUserId)] : []),
      ]),
    ],
    refs: [repository.default_branch],
  });
  const applicationDigest = await digest(
    new TextEncoder().encode(canonicalJson({ application, source, trust }))
  );

  const newest = await env.DB.prepare(
    `SELECT ${applicationColumns} FROM actions_signing_applications WHERE owner_id=? AND repository_id=? AND name=? ORDER BY created_at DESC,rowid DESC LIMIT 1`
  )
    .bind(ownerId, repositoryId, application.name)
    .first<ApplicationRow>();
  if (newest && newest.digest === applicationDigest) {
    const existing = applicationEntry(newest);
    if (
      existing &&
      (existing.state === "pending" ||
        (existing.state === "approved" &&
          existing.profileRevision ===
            (await activeRevision(env, ownerId, repositoryId, application.name))))
    )
      return { entry: existing, created: false };
  }

  const pending = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM actions_signing_applications WHERE owner_id=? AND repository_id=? AND state='pending' AND name<>?`
  )
    .bind(ownerId, repositoryId, application.name)
    .first<{ total: number }>();
  const pendingFromSource = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM actions_signing_applications WHERE owner_id=? AND repository_id=? AND state='pending' AND name<>? AND json_extract(source_json,'$.repositoryId')=?`
  )
    .bind(ownerId, repositoryId, application.name, claims.repository_id)
    .first<{ total: number }>();
  if (
    (pending?.total ?? 0) >= MAX_PENDING_APPLICATIONS ||
    (pendingFromSource?.total ?? 0) >= MAX_PENDING_PER_SOURCE
  )
    throw rejected(
      "signing_application_limit",
      "Too many signing applications are waiting for approval.",
      429
    );
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM actions_signing_applications WHERE owner_id=? AND repository_id=? AND name=? AND state='pending' AND json_extract(source_json,'$.repositoryId')=?`
    ).bind(ownerId, repositoryId, application.name, claims.repository_id),
    env.DB.prepare(
      `INSERT INTO actions_signing_applications(id,owner_id,repository_id,name,platform,digest,application_json,source_json,trust,state,created_at) VALUES(?,?,?,?,?,?,?,?,?,'pending',?)`
    ).bind(
      id,
      ownerId,
      repositoryId,
      application.name,
      application.platform,
      applicationDigest,
      JSON.stringify(application),
      JSON.stringify(source),
      trust,
      now
    ),
  ]);
  const created = await requireApplication(env, ownerId, repositoryId, id);
  log.info("signing-application:created", { platform: application.platform, trust });
  return { entry: created.entry, created: true };
}

/** Re-checks that a stored application's source is still trusted by the account. */
async function assertStillTrusted(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  entry: SigningApplicationEntry
): Promise<void> {
  if (entry.trust === "authorized") {
    const trusted = await env.DB.prepare(
      `SELECT 1 AS trusted FROM actions_signing_trusted_sources WHERE owner_id=? AND repository_id=? AND github_repository_id=?`
    )
      .bind(ownerId, repositoryId, entry.source.repositoryId)
      .first<{ trusted: number }>();
    if (!trusted) throw notTrusted();
    return;
  }
  const token = await sourceToken(env, ownerId, repositoryId);
  const account = await sourceTokenAccount(env, ownerId, repositoryId);
  const repository = await githubRepository(env, token, entry.source.fullName);
  if (
    !account.githubUserId ||
    String(repository.id) !== entry.source.repositoryId ||
    String(repository.owner.id) !== account.githubUserId
  )
    throw notTrusted();
}

export async function approveApplication(
  env: SigningEnv,
  user: TrustedUser,
  repositoryId: string,
  id: string
): Promise<SigningApplicationEntry> {
  const { entry } = await requireApplication(env, user.id, repositoryId, id);
  if (entry.state !== "pending")
    throw new ApplicationError(
      409,
      "signing_application_not_pending",
      "The signing application is not waiting for approval."
    );
  const { application, source } = entry;
  await assertStillTrusted(env, user.id, repositoryId, entry);
  await assertNameAvailable(env, user.id, repositoryId, application.name, source.repositoryId);
  await assertBundlesAvailable(env, user.id, repositoryId, application, source.repositoryId);

  const settings = await appleTeamSettings(env, user.id, repositoryId);
  const workflow = settings?.[application.platform];
  if (!settings || !workflow)
    throw new ApplicationError(
      409,
      "signing_apple_team_unconfigured",
      "Configure the Apple team and its signing workflow first."
    );
  const document = {
    name: application.name,
    platform: application.platform,
    timeoutMinutes: workflow.timeoutMinutes,
    enabled: true,
    workflowPath: workflow.workflowPath,
    workflowOid: workflow.workflowOid,
    policy: {
      stage: application.platform === "ios" ? "ios_sign" : "sign",
      teamId: settings.teamId,
      project: {
        id: application.name,
        enabled: true,
        max_artifact_bytes: application.maxArtifactBytes,
        ...(application.platform === "ios"
          ? { ios: application.ios }
          : { macos: application.macos }),
      },
      sourceRepositories: [
        {
          id: source.repositoryId,
          fullName: source.fullName,
          workflowPath: source.workflowPath,
          artifactName: application.artifactName,
          actorIds: source.actorIds,
          events: application.events,
          refs: source.refs,
          ...(application.releaseTagPattern && {
            releaseTagPattern: application.releaseTagPattern,
          }),
        },
      ],
    },
  };
  let revision: string;
  try {
    ({ revision } = await approveSigningProfileDocument(
      env,
      user,
      repositoryId,
      application.name,
      document,
      (approved, approvedAt) => {
        const applied = `EXISTS (SELECT 1 FROM actions_signing_applications WHERE id=? AND state='approved' AND profile_revision=? AND decided_at=?)`;
        const params = [id, approved.revision, approvedAt];
        return {
          before: [
            env.DB.prepare(
              `UPDATE actions_signing_applications SET state='approved',profile_revision=?,decided_at=? WHERE id=? AND owner_id=? AND repository_id=? AND state='pending'`
            ).bind(approved.revision, approvedAt, id, user.id, repositoryId),
          ],
          condition: { sql: applied, params },
          after: [
            env.DB.prepare(
              `UPDATE actions_signing_applications SET state='superseded',decided_at=? WHERE owner_id=? AND repository_id=? AND name=? AND state='approved' AND id<>? AND ${applied}`
            ).bind(approvedAt, user.id, repositoryId, application.name, id, ...params),
          ],
        };
      }
    ));
  } catch (error) {
    throw workflowFailure(error) ?? error;
  }
  const decided = await applicationRow(env, user.id, repositoryId, id);
  if (decided?.state !== "approved" || decided.profile_revision !== revision)
    throw new ApplicationError(
      409,
      "signing_application_not_pending",
      "The signing application is not waiting for approval."
    );
  logger(env).info("signing-application:approved", { platform: application.platform });
  return provisionApplication(env, user.id, repositoryId, id);
}

export async function rejectApplication(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  id: string
): Promise<SigningApplicationEntry> {
  const { entry } = await requireApplication(env, ownerId, repositoryId, id);
  if (entry.state !== "pending")
    throw new ApplicationError(
      409,
      "signing_application_not_pending",
      "The signing application is not waiting for approval."
    );
  await env.DB.prepare(
    `UPDATE actions_signing_applications SET state='rejected',decided_at=? WHERE id=? AND owner_id=? AND repository_id=? AND state='pending'`
  )
    .bind(Date.now(), id, ownerId, repositoryId)
    .run();
  const rejected = (await requireApplication(env, ownerId, repositoryId, id)).entry;
  if (rejected.state !== "rejected")
    throw new ApplicationError(
      409,
      "signing_application_not_pending",
      "The signing application is not waiting for approval."
    );
  return rejected;
}

type ProvisionOutcome = { state: "skipped" | "succeeded" | "failed"; detail: string };

async function provisionOutcome(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  application: SigningApplication,
  stillCurrent: () => Promise<boolean>
): Promise<ProvisionOutcome> {
  if (application.platform !== "ios")
    return { state: "skipped", detail: "Provisioning applies to iOS applications only." };
  const bundles = application.bundles;
  if (!bundles)
    return { state: "skipped", detail: "The application declares no bundles to provision." };
  const key = await readTeamCredential(
    env,
    ownerId,
    repositoryId,
    "apple-connect",
    teamCredentialSchemas["apple-connect"]
  );
  const development = await readTeamCredential(
    env,
    ownerId,
    repositoryId,
    "apple-development",
    teamCredentialSchemas["apple-development"]
  );
  const missing = [!key && "apple-connect", !development && "apple-development"].filter(Boolean);
  if (!key || !development)
    return { state: "skipped", detail: `Missing team credentials: ${missing.join(", ")}.` };
  const certificate = pkcs12LeafCertificate(
    development.certificate_p12,
    development.certificate_password
  );
  const result = await provisionIosDevelopmentProfiles({ key, certificate, bundles });
  if (!result.ok) return { state: "failed", detail: `${result.code}: ${result.detail}` };
  const declared = new Set(bundles.map((bundle) => bundle.identifier));
  const stored = z
    .array(
      z.object({
        bundleId: z.string().refine((bundleId) => declared.has(bundleId)),
        profile: provisioningProfileSchema,
        expiresAt: z.number().int().positive().nullable(),
      })
    )
    .max(bundles.length)
    .safeParse(result.profiles);
  if (!stored.success)
    return {
      state: "failed",
      detail: "provision_response_invalid: Apple returned unusable profiles.",
    };
  if (!(await stillCurrent())) throw notCurrent();
  const now = Date.now();
  if (stored.data.length)
    await env.DB.batch(
      stored.data.map((item) =>
        env.DB.prepare(
          `INSERT INTO actions_signing_apple_profiles(owner_id,repository_id,bundle_id,profile,source,expires_at,updated_at) VALUES(?,?,?,?,'connect',?,?)
          ON CONFLICT(owner_id,repository_id,bundle_id) DO UPDATE SET profile=excluded.profile,source='connect',expires_at=excluded.expires_at,updated_at=excluded.updated_at`
        ).bind(ownerId, repositoryId, item.bundleId, item.profile, item.expiresAt, now)
      )
    );
  return {
    state: "succeeded",
    detail: result.notes.join(" ") || `Provisioned ${stored.data.length} profile(s).`,
  };
}

/** Provisions an approved application's profiles and records the outcome; a failure never undoes the approval. */
export async function provisionApplication(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  id: string
): Promise<SigningApplicationEntry> {
  const { entry } = await requireApplication(env, ownerId, repositoryId, id);
  const current = async () => {
    const row = await applicationRow(env, ownerId, repositoryId, id);
    return (
      row?.state === "approved" &&
      row.profile_revision === entry.profileRevision &&
      row.profile_revision === (await activeRevision(env, ownerId, repositoryId, row.name))
    );
  };
  if (!(await current())) throw notCurrent();
  let outcome: ProvisionOutcome;
  try {
    outcome = await provisionOutcome(env, ownerId, repositoryId, entry.application, current);
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    logger(env).error("signing-application:provision-failed", {
      errorType: error instanceof Error ? error.name : "unknown",
    });
    outcome = { state: "failed", detail: "provision_error: Provisioning could not run." };
  }
  if (outcome.state === "failed")
    logger(env).warn("signing-application:provision-rejected", {
      detail: outcome.detail.slice(0, 200),
    });
  await env.DB.prepare(
    `UPDATE actions_signing_applications SET provision_state=?,provision_detail=? WHERE id=? AND owner_id=? AND repository_id=?`
  )
    .bind(outcome.state, outcome.detail.slice(0, 500), id, ownerId, repositoryId)
    .run();
  return (await requireApplication(env, ownerId, repositoryId, id)).entry;
}

const UPLOAD_MAX_UNPACKED_BYTES = 4_000_000_000;

/** The profile name an IPA upload for `bundleId` signs under; the digest keeps names unique per bundle id. */
async function uploadProfileName(bundleId: string) {
  const slug = bundleId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
  const hash = (await digest(new TextEncoder().encode(bundleId))).slice(7, 15);
  return `ipa-${slug ? `${slug}-` : ""}${hash}`;
}

/**
 * Approves, as the owner's own upload, the profile that re-signs IPAs with the Apple team's development certificate:
 * for `requestedBundleId`, or, without one, the team's derived profile that signs each IPA under its own identifier
 * with the first segment replaced by the team's bundle prefix.
 */
export async function approveUploadProfile(
  env: SigningEnv,
  user: TrustedUser,
  repositoryId: string,
  requestedBundleId: string | null
): Promise<SigningProfile> {
  const settings = await appleTeamSettings(env, user.id, repositoryId);
  const workflow = settings?.ios;
  if (!settings || !workflow)
    throw new ApplicationError(
      409,
      "signing_apple_team_unconfigured",
      "Configure the Apple team and its iOS signing workflow first."
    );
  const bundleId = requestedBundleId ?? settings.bundlePrefix;
  if (!bundleId)
    throw new ApplicationError(
      409,
      "signing_bundle_prefix_unconfigured",
      "Set the Apple team's bundle prefix, or enter a bundle identifier."
    );
  const credentials = await env.DB.prepare(
    `SELECT kind FROM actions_signing_team_credentials WHERE owner_id=? AND repository_id=? AND kind IN ('apple-development','apple-connect')`
  )
    .bind(user.id, repositoryId)
    .all<{ kind: string }>();
  const kinds = new Set((credentials.results ?? []).map((row) => row.kind));
  const storedProfile = await env.DB.prepare(
    `SELECT 1 AS present FROM actions_signing_apple_profiles WHERE owner_id=? AND repository_id=? AND bundle_id=?`
  )
    .bind(user.id, repositoryId, bundleId)
    .first<{ present: number }>();
  if (
    !kinds.has("apple-development") ||
    (!kinds.has("apple-connect") && (!requestedBundleId || !storedProfile))
  )
    throw new ApplicationError(
      409,
      "signing_team_credentials_missing",
      "Install the apple-development and apple-connect team credentials first."
    );
  const rows = await env.DB.prepare(
    `SELECT profile_json FROM actions_signing_profiles WHERE owner_id=? AND repository_id=? AND revoked_at IS NULL LIMIT ?`
  )
    .bind(user.id, repositoryId, MAX_PROFILE_SCAN)
    .all<{ profile_json: string }>();
  const name = requestedBundleId ? await uploadProfileName(requestedBundleId) : "ipa-auto";
  for (const row of rows.results ?? []) {
    let other: ReturnType<typeof SigningProfileSchema.safeParse>;
    try {
      other = SigningProfileSchema.safeParse(JSON.parse(row.profile_json));
    } catch {
      continue;
    }
    if (!other.success) continue;
    if (other.data.name === name) {
      if (other.data.policy.upload) continue;
      throw nameTaken();
    }
    const used =
      other.data.policy.project.ios?.bundle_id ?? other.data.policy.project.macos?.bundle_id;
    if (
      !other.data.policy.upload &&
      used &&
      (used === bundleId || bundleId.startsWith(`${used}.`) || used.startsWith(`${bundleId}.`))
    )
      throw new ApplicationError(
        409,
        "signing_application_bundle_taken",
        "This bundle identifier belongs to another signing profile."
      );
  }
  try {
    return await approveSigningProfileDocument(env, user, repositoryId, name, {
      name,
      platform: "ios",
      timeoutMinutes: workflow.timeoutMinutes,
      enabled: true,
      workflowPath: workflow.workflowPath,
      workflowOid: workflow.workflowOid,
      policy: {
        stage: "ios_sign",
        teamId: settings.teamId,
        upload: requestedBundleId ? "fixed" : "derived",
        project: {
          id: name,
          enabled: true,
          max_artifact_bytes: SIGNING_IPA_MAX_BYTES,
          ios: {
            bundle_id: bundleId,
            architecture: "arm64",
            max_unpacked_bytes: UPLOAD_MAX_UNPACKED_BYTES,
          },
        },
        sourceRepositories: [],
      },
    });
  } catch (error) {
    throw workflowFailure(error) ?? error;
  }
}

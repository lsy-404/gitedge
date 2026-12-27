import { GitFileSchema } from "../../../../packages/contracts/src/forge";
import {
  SigningPolicySchema,
  SigningProfileSchema,
  SigningProfileMetadataSchema,
  SigningCredentialsStatusSchema,
  SIGNING_CREDENTIAL_KINDS,
  SigningSourceCredentialSchema,
  SigningSourceCredentialStatusSchema,
  SigningAppleTeamSettingsSchema,
  SIGNING_UPLOAD_SOURCE,
  type SigningMachineContext,
  type SigningPlatform,
  type SigningProfile,
  type SigningSubmission,
  type SigningCredentialKind,
  type SigningCredentialsStatus,
  type SigningAppleTeamSettings,
} from "../../../../packages/contracts/src/signing";
import {
  archiveDigest,
  credentialsSchema as macosCredentialsSchema,
  windowsCredentialsSchema,
  iosDevelopmentCredentialsSchema,
  provisioningProfileSchema,
  notarizationCredentialsSchema,
  androidCredentialsSchema,
  macosVerificationSchema,
  windowsVerificationSchema,
  iosVerificationSchema,
  androidVerificationSchema,
  signedFileName,
} from "../../../../packages/contracts/signing-native.mjs";
import type { TrustedUser } from "../../../../packages/contracts/src/index";
import { trustedHeaders } from "../../../../packages/contracts/src/index";
import { hasRecentAuth } from "../../../../packages/contracts/src/security";
import { parseDocument } from "yaml";
import { z } from "zod";
import type {
  IosGrantBundles,
  SigningEnv,
  SigningExecutionHooks,
  SourceVerification,
} from "./types";
import { validateSingleSigningJob } from "../runner-workflow";
import { createLogger } from "../../../../src/worker/common/logger";
import { readJsonLimited } from "../../../../src/worker/common/readText";
import {
  base64ToBytes,
  base64UrlToBytes,
  bytesToBase64,
  bytesToBase64Url,
} from "../../../../src/worker/common/encoding";
import {
  chainToBase64,
  loadRemoteSigningKey,
  matchesAndroidCertificate,
  pkcs12LeafCertificate,
} from "./remote-keys";
import { provisionIosDevelopmentProfiles } from "./apple-connect";
import { createRemoteJWKSet, jwtVerify } from "jose";

const sha = /^[a-f0-9]{40}$/;
const githubOidcIssuer = "https://token.actions.githubusercontent.com";
const githubOidcKeys = createRemoteJWKSet(new URL(`${githubOidcIssuer}/.well-known/jwks`), {
  timeoutDuration: 5000,
});
export const digest = (bytes: Uint8Array) =>
  crypto.subtle
    .digest("SHA-256", new Uint8Array(bytes).buffer)
    .then(
      (value) =>
        `sha256:${Array.from(new Uint8Array(value), (b) => b.toString(16).padStart(2, "0")).join("")}`
    );

export async function readProfile(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  name: string
): Promise<SigningProfile | null> {
  const row = await env.DB.prepare(
    `SELECT profile_json,approved_by,approved_at FROM actions_signing_profiles WHERE owner_id=? AND repository_id=? AND name=? AND revoked_at IS NULL`
  )
    .bind(ownerId, repositoryId, name)
    .first<{ profile_json: string; approved_by: string; approved_at: number }>();
  if (!row || row.approved_by !== ownerId || !Number.isSafeInteger(row.approved_at)) return null;
  try {
    const profile = SigningProfileSchema.parse(JSON.parse(row.profile_json));
    const { revision, ...immutable } = profile;
    if (
      !profile.enabled ||
      (await digest(new TextEncoder().encode(JSON.stringify(profile.policy)))) !==
        profile.policyDigest ||
      (await digest(new TextEncoder().encode(JSON.stringify(immutable)))).slice(7, 47) !== revision
    )
      return null;
    return profile;
  } catch {
    return null;
  }
}

export async function githubJson(token: string, path: string): Promise<unknown> {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "gitedge-actions-signing",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("signing_source_metadata_unavailable");
  }
  const body = await readJsonLimited(response, 1_048_576);
  if (body === null) throw new Error("signing_source_metadata_unavailable");
  return body;
}

export const githubRunSchema = z
  .object({
    repository: z.object({ id: z.number().int().positive() }).passthrough(),
    head_sha: z.string().regex(/^[a-f0-9]{40}$/),
    status: z.enum(["queued", "in_progress", "completed"]),
    conclusion: z.string().nullable(),
    path: z.string(),
    event: z.string(),
    head_branch: z.string(),
    actor: z.object({ id: z.number().int().positive() }).passthrough(),
  })
  .passthrough();

const githubRunIdentitySchema = z.object({
  repository_id: z.string(),
  run_id: z.string(),
  run_attempt: z.string(),
  actor_id: z.string(),
  ref: z.string(),
  event_name: z.string(),
  workflow_ref: z.string(),
  workflow_sha: z.string(),
});

const sourceRejected = (reason: string, detail?: string): SourceVerification => ({
  ok: false,
  reason,
  ...(detail ? { detail } : {}),
});

/** Verifies a GitHub Actions OIDC token; `detail` names the failure without echoing token content. */
export async function verifyGitHubOidcToken(
  token: string,
  audience: string
): Promise<{ ok: true; payload: unknown } | { ok: false; detail: string; unavailable: boolean }> {
  try {
    const { payload } = await jwtVerify(token, githubOidcKeys, {
      issuer: githubOidcIssuer,
      audience,
      algorithms: ["RS256"],
      clockTolerance: 30,
    });
    return { ok: true, payload };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const claim = (error as { claim?: unknown }).claim;
    const parts = [typeof code === "string" ? code : "unknown"];
    if (typeof claim === "string") parts.push(claim);
    // A key-set timeout, a failed key-set fetch or a non-JOSE error says nothing about the token itself.
    const unavailable =
      code === undefined || code === "ERR_JWKS_TIMEOUT" || code === "ERR_JOSE_GENERIC";
    return { ok: false, detail: parts.join(":"), unavailable };
  }
}

async function verifyGitHubRunIdentity(
  token: string,
  audience: string,
  repo: SigningProfile["policy"]["sourceRepositories"][number],
  input: SigningSubmission,
  actorId: number,
  ref: string,
  eventName: string
): Promise<SourceVerification> {
  const verified = await verifyGitHubOidcToken(token, audience);
  if (!verified.ok) return sourceRejected("run_identity_invalid", verified.detail);
  const payload = verified.payload;
  const claims = githubRunIdentitySchema.safeParse(payload);
  if (!claims.success) return sourceRejected("run_identity_invalid", "claims_schema");
  const workflowRef = `${repo.fullName}/${repo.workflowPath}@${ref}`;
  const mismatch = (
    [
      ["repository_id", claims.data.repository_id === repo.id],
      ["run_id", claims.data.run_id === input.sourceRunId],
      ["run_attempt", claims.data.run_attempt === "1"],
      ["actor_id", claims.data.actor_id === String(actorId)],
      ["ref", claims.data.ref === ref],
      ["event_name", claims.data.event_name === eventName],
      ["workflow_sha", claims.data.workflow_sha === input.sourceCommitOid],
      ["workflow_ref", claims.data.workflow_ref.toLowerCase() === workflowRef.toLowerCase()],
    ] as const
  ).find(([, matches]) => !matches);
  return mismatch ? sourceRejected(`run_identity_claim_${mismatch[0]}`) : { ok: true };
}

async function githubTagCommit(
  token: string,
  fullName: string,
  tag: string
): Promise<string | null> {
  const objectSchema = z.object({ type: z.enum(["commit", "tag"]), sha: z.string().regex(sha) });
  const reference = z.object({ object: objectSchema }).passthrough();
  const initial = reference.safeParse(
    await githubJson(token, `/repos/${fullName}/git/ref/tags/${encodeURIComponent(tag)}`)
  );
  if (!initial.success) throw new Error("signing_source_repository_metadata_failed");
  let object = initial.data.object;
  for (let depth = 0; object.type === "tag" && depth < 4; depth++) {
    const annotated = z
      .object({ object: objectSchema })
      .passthrough()
      .safeParse(await githubJson(token, `/repos/${fullName}/git/tags/${object.sha}`));
    if (!annotated.success) throw new Error("signing_source_repository_metadata_failed");
    object = annotated.data.object;
  }
  return object.type === "commit" ? object.sha : null;
}

async function githubCommitOnDefaultBranch(
  token: string,
  fullName: string,
  defaultBranch: string,
  shaValue: string
): Promise<boolean> {
  const comparison = z
    .object({
      status: z.enum(["ahead", "behind", "identical", "diverged"]),
      ahead_by: z.number().int().nonnegative(),
    })
    .passthrough()
    .safeParse(
      await githubJson(
        token,
        `/repos/${fullName}/compare/${encodeURIComponent(defaultBranch)}...${shaValue}`
      )
    );
  if (!comparison.success) throw new Error("signing_source_repository_metadata_failed");
  return (
    comparison.data.status === "identical" ||
    (comparison.data.status === "behind" && comparison.data.ahead_by === 0)
  );
}

async function verifySource(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  input: SigningSubmission,
  profile: SigningProfile,
  runIdentity: string | null = null,
  audience = ""
): Promise<SourceVerification> {
  const sourceStep = async <T>(code: string, operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch {
      throw new Error(code);
    }
  };
  // Upload profiles admit only the owner's browser upload, never a token submission.
  if (profile.policy.upload) return sourceRejected("source_upload_only");
  const token = await storedSourceCredential(env, ownerId, repositoryId);
  if (!token) return sourceRejected("source_credential_unavailable");
  const repo = profile.policy.sourceRepositories.find(
    (item) => item.id === input.sourceRepositoryId
  );
  if (
    !repo ||
    !/^[1-9]\d*$/.test(repo.id) ||
    !/^[\w.-]+\/[\w.-]+$/.test(repo.fullName) ||
    !Array.isArray(repo.actorIds) ||
    !Array.isArray(repo.events) ||
    !Array.isArray(repo.refs)
  )
    return sourceRejected("source_repository_not_allowed");
  if (!/^[1-9]\d*$/.test(input.sourceRunId)) return sourceRejected("run_id_invalid");
  const run = githubRunSchema.safeParse(
    await sourceStep("signing_source_run_metadata_failed", () =>
      githubJson(
        token,
        `/repos/${repo.fullName}/actions/runs/${encodeURIComponent(input.sourceRunId)}`
      )
    )
  );
  if (!run.success) throw new Error("signing_source_run_metadata_failed");
  if (String(run.data.repository.id) !== repo.id) return sourceRejected("run_repository_mismatch");
  if (run.data.head_sha !== input.sourceCommitOid) return sourceRejected("run_head_mismatch");
  // GitHub reports a run as queued while any of its jobs still waits for a runner.
  if (run.data.status === "completed") return sourceRejected("run_completed");
  if (run.data.path.split("@")[0] !== repo.workflowPath)
    return sourceRejected("run_workflow_mismatch");
  if (!repo.actorIds.includes(run.data.actor.id)) return sourceRejected("run_actor_not_allowed");
  const repositoryInfo = z
    .object({ default_branch: z.string().min(1).max(256) })
    .passthrough()
    .safeParse(
      await sourceStep("signing_source_repository_metadata_failed", () =>
        githubJson(token, `/repos/${repo.fullName}`)
      )
    );
  if (!repositoryInfo.success) throw new Error("signing_source_repository_metadata_failed");
  const defaultBranch = repositoryInfo.data.default_branch;
  if (repo.releaseTagPattern) {
    const tag = `v${input.version}`;
    if (run.data.event !== "push" || !repo.events.includes("push"))
      return sourceRejected("run_event_not_allowed");
    if (run.data.head_branch !== tag || !new RegExp(repo.releaseTagPattern).test(tag))
      return sourceRejected("run_ref_not_allowed");
    if (!runIdentity || runIdentity.length > 16_384) return sourceRejected("run_identity_missing");
    const identity = await verifyGitHubRunIdentity(
      runIdentity,
      audience,
      repo,
      input,
      run.data.actor.id,
      `refs/tags/${tag}`,
      "push"
    );
    if (!identity.ok) return identity;
    const tagCommit = await githubTagCommit(token, repo.fullName, tag);
    if (tagCommit !== run.data.head_sha) return sourceRejected("release_tag_mismatch");
    if (
      !(await githubCommitOnDefaultBranch(token, repo.fullName, defaultBranch, run.data.head_sha))
    )
      return sourceRejected("release_not_on_default_branch");
  } else {
    if (run.data.head_branch !== defaultBranch || !repo.refs.includes(run.data.head_branch))
      return sourceRejected("run_ref_not_allowed");
    if (!repo.events.includes(run.data.event)) return sourceRejected("run_event_not_allowed");
    if (!runIdentity || runIdentity.length > 16_384) return sourceRejected("run_identity_missing");
    return await verifyGitHubRunIdentity(
      runIdentity,
      audience,
      repo,
      input,
      run.data.actor.id,
      `refs/heads/${defaultBranch}`,
      run.data.event
    );
  }
  return { ok: true };
}

async function verifySourceCurrent(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  input: SigningSubmission,
  profile: SigningProfile
): Promise<boolean> {
  if (input.sourceRepositoryId === SIGNING_UPLOAD_SOURCE)
    return (
      (profile.platform === "android" || !!profile.policy.upload) &&
      input.sourceRunId === SIGNING_UPLOAD_SOURCE &&
      input.sourceCommitOid === input.sourceDigest.slice(7, 47)
    );
  if (profile.policy.upload) return false;
  const token = await storedSourceCredential(env, ownerId, repositoryId);
  const repo = profile.policy.sourceRepositories.find(
    (item) => item.id === input.sourceRepositoryId
  );
  if (!token || !repo) return false;
  const run = githubRunSchema.safeParse(
    await githubJson(
      token,
      `/repos/${repo.fullName}/actions/runs/${encodeURIComponent(input.sourceRunId)}`
    )
  );
  if (!run.success) throw new Error("signing_source_run_metadata_failed");
  if (
    String(run.data.repository.id) !== repo.id ||
    run.data.head_sha !== input.sourceCommitOid ||
    (run.data.status === "completed" &&
      !["success", "failure"].includes(run.data.conclusion ?? "")) ||
    run.data.path.split("@")[0] !== repo.workflowPath ||
    !repo.actorIds.includes(run.data.actor.id)
  )
    return false;
  const repositoryInfo = z
    .object({ default_branch: z.string().min(1).max(256) })
    .passthrough()
    .safeParse(await githubJson(token, `/repos/${repo.fullName}`));
  if (!repositoryInfo.success) throw new Error("signing_source_repository_metadata_failed");
  if (repo.releaseTagPattern) {
    const tag = `v${input.version}`;
    if (
      run.data.head_branch !== tag ||
      run.data.event !== "push" ||
      !new RegExp(repo.releaseTagPattern).test(tag) ||
      !repo.events.includes("push")
    )
      return false;
    return (
      (await githubTagCommit(token, repo.fullName, tag)) === run.data.head_sha &&
      (await githubCommitOnDefaultBranch(
        token,
        repo.fullName,
        repositoryInfo.data.default_branch,
        run.data.head_sha
      ))
    );
  }
  return (
    run.data.head_branch === repositoryInfo.data.default_branch &&
    repo.events.includes(run.data.event) &&
    repo.refs.includes(run.data.head_branch)
  );
}

export async function storedSourceCredential(
  env: Pick<SigningEnv, "DB" | "SIGNING_ENCRYPTION_KEY">,
  ownerId: string,
  repositoryId: string
): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT ciphertext FROM actions_signing_source_token WHERE owner_id=? AND repository_id=?`
  )
    .bind(ownerId, repositoryId)
    .first<{ ciphertext: string }>();
  if (!row) return null;
  try {
    const [ivText, cipherText, extra] = row.ciphertext.split(".");
    if (!ivText || !cipherText || extra) return null;
    const iv = base64ToBytes(ivText);
    const cipher = base64ToBytes(cipherText);
    const aad = new TextEncoder().encode(`${ownerId}:${repositoryId}:github-source`);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      await credentialKey(env.SIGNING_ENCRYPTION_KEY),
      cipher
    );
    return SigningSourceCredentialSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)))
      .token;
  } catch {
    return null;
  }
}

function keyBytes(secret: string): Uint8Array<ArrayBuffer> {
  const value = base64UrlToBytes(secret);
  if (value.length !== 32) throw new Error("signing_encryption_key_invalid");
  return value;
}
async function credentialKey(secret: string) {
  return crypto.subtle.importKey("raw", keyBytes(secret), "AES-GCM", false, ["encrypt", "decrypt"]);
}
export const credentialSchemas = {
  "apple-development": iosDevelopmentCredentialsSchema,
  "apple-developer-id": iosDevelopmentCredentialsSchema,
  "apple-connect": notarizationCredentialsSchema,
  windows: windowsCredentialsSchema,
  android: androidCredentialsSchema,
} satisfies Record<SigningCredentialKind, z.ZodType>;

export const credentialAad = (ownerId: string, repositoryId: string, kind: SigningCredentialKind) =>
  `${ownerId}:${repositoryId}:credential:${kind}`;

const androidProfileAad = (ownerId: string, repositoryId: string, revision: string) =>
  `${credentialAad(ownerId, repositoryId, "android")}:profile:${revision}`;

export async function setAndroidProfileCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  profile: SigningProfile,
  value: unknown
): Promise<boolean> {
  const recipe = profile.policy.project.android;
  if (profile.platform !== "android" || recipe?.credential_scope !== "profile") return false;
  const safe = androidCredentialsSchema.parse(value);
  if (!(await matchesAndroidCertificate(safe, recipe.certificate_sha256))) return false;
  const envelope = await sealEnvelope(
    env,
    safe,
    androidProfileAad(ownerId, repositoryId, profile.revision)
  );
  const result = await env.DB.prepare(
    `INSERT INTO actions_signing_credentials(owner_id,repository_id,profile_revision,platform,ciphertext,updated_at)
     SELECT owner_id,repository_id,revision,'android',?,? FROM actions_signing_profiles
     WHERE owner_id=? AND repository_id=? AND name=? AND revision=? AND revoked_at IS NULL
     ON CONFLICT(owner_id,repository_id,profile_revision,platform) DO UPDATE SET ciphertext=excluded.ciphertext,updated_at=excluded.updated_at`
  )
    .bind(envelope, Date.now(), ownerId, repositoryId, profile.name, profile.revision)
    .run();
  return result.meta.changes === 1;
}

export async function removeAndroidProfileCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  revision: string
): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM actions_signing_credentials WHERE owner_id=? AND repository_id=? AND profile_revision=? AND platform='android'`
  )
    .bind(ownerId, repositoryId, revision)
    .run();
}

export async function signingCredentialsStatus(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string
): Promise<SigningCredentialsStatus> {
  const rows = await env.DB.prepare(
    `SELECT kind,updated_at FROM actions_signing_global_credentials WHERE owner_id=? AND repository_id=?`
  )
    .bind(ownerId, repositoryId)
    .all<{ kind: string; updated_at: number }>();
  const updated = new Map((rows.results ?? []).map((row) => [row.kind, row.updated_at]));
  const scoped = await env.DB.prepare(
    `SELECT p.name,p.revision,
        json_extract(p.profile_json,'$.policy.project.android.package_name') AS package_name,
        json_extract(p.profile_json,'$.policy.project.android.certificate_sha256') AS certificate_sha256,
        c.updated_at
     FROM actions_signing_profiles p LEFT JOIN actions_signing_credentials c
       ON c.owner_id=p.owner_id AND c.repository_id=p.repository_id AND c.profile_revision=p.revision AND c.platform='android'
     WHERE p.owner_id=? AND p.repository_id=? AND p.revoked_at IS NULL
       AND json_extract(p.profile_json,'$.enabled')=1
       AND json_extract(p.profile_json,'$.policy.project.android.credential_scope')='profile'
     ORDER BY p.name`
  )
    .bind(ownerId, repositoryId)
    .all<{
      name: string;
      revision: string;
      package_name: string;
      certificate_sha256: string;
      updated_at: number | null;
    }>();
  return SigningCredentialsStatusSchema.parse({
    credentials: [
      ...SIGNING_CREDENTIAL_KINDS.map((kind) => ({
        kind,
        configured: updated.has(kind),
        updatedAt: updated.get(kind) ?? null,
      })),
      ...scoped.results.map((row) => ({
        kind: "android",
        profile: {
          name: row.name,
          revision: row.revision,
          packageName: row.package_name,
          certificateSha256: row.certificate_sha256,
        },
        configured: row.updated_at !== null,
        updatedAt: row.updated_at,
      })),
    ],
  });
}

export async function installSigningCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kind: SigningCredentialKind,
  value: unknown
): Promise<void> {
  const safe = credentialSchemas[kind].parse(value);
  const envelope = await sealEnvelope(env, safe, credentialAad(ownerId, repositoryId, kind));
  await env.DB.prepare(
    `INSERT INTO actions_signing_global_credentials(owner_id,repository_id,kind,ciphertext,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(owner_id,repository_id,kind) DO UPDATE SET ciphertext=excluded.ciphertext,updated_at=excluded.updated_at`
  )
    .bind(ownerId, repositoryId, kind, envelope, Date.now())
    .run();
}

export async function removeSigningCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kind: SigningCredentialKind
): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM actions_signing_global_credentials WHERE owner_id=? AND repository_id=? AND kind=?`
  )
    .bind(ownerId, repositoryId, kind)
    .run();
}

interface CredentialEnvelope {
  readonly kind: SigningCredentialKind;
  readonly ciphertext: string;
  readonly updatedAt: number;
}

async function credentialEnvelopes(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kinds: readonly SigningCredentialKind[]
): Promise<Map<SigningCredentialKind, CredentialEnvelope>> {
  const rows = await env.DB.prepare(
    `SELECT kind,ciphertext,updated_at FROM actions_signing_global_credentials WHERE owner_id=? AND repository_id=? AND kind IN (${kinds.map(() => "?").join(",")})`
  )
    .bind(ownerId, repositoryId, ...kinds)
    .all<{ kind: SigningCredentialKind; ciphertext: string; updated_at: number }>();
  return new Map(
    (rows.results ?? []).map((row) => [
      row.kind,
      { kind: row.kind, ciphertext: row.ciphertext, updatedAt: row.updated_at },
    ])
  );
}

async function openCredential<K extends SigningCredentialKind>(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kind: K,
  ciphertext: string
): Promise<z.infer<(typeof credentialSchemas)[K]>> {
  return credentialSchemas[kind].parse(
    await openEnvelope(env, ciphertext, credentialAad(ownerId, repositoryId, kind))
  ) as z.infer<(typeof credentialSchemas)[K]>;
}

export async function readSigningCredential<K extends SigningCredentialKind>(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  kind: K
): Promise<z.infer<(typeof credentialSchemas)[K]> | null> {
  const row = (await credentialEnvelopes(env, ownerId, repositoryId, [kind])).get(kind);
  return row ? openCredential(env, ownerId, repositoryId, kind, row.ciphertext) : null;
}

interface GitHubAccount {
  readonly id: string;
  readonly login: string | null;
}

// A rejected token (401) throws; any other failure leaves the account unknown.
async function githubTokenAccount(token: string): Promise<GitHubAccount | null> {
  let response: Response;
  try {
    response = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
        "User-Agent": "gitedge",
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return null;
  }
  if (response.status === 401) {
    await response.body?.cancel();
    throw new Error("github_token_invalid");
  }
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  try {
    const body = (await response.json()) as { id?: unknown; login?: unknown };
    const login = body.login;
    if (typeof body.id !== "number" || !Number.isSafeInteger(body.id) || body.id < 1) return null;
    return {
      id: String(body.id),
      login: typeof login === "string" && login.length > 0 && login.length <= 100 ? login : null,
    };
  } catch {
    return null;
  }
}

export async function installSigningSourceCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  value: unknown
): Promise<void> {
  const sourceToken = SigningSourceCredentialSchema.parse(value).token;
  const account = await githubTokenAccount(sourceToken);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`${ownerId}:${repositoryId}:github-source`);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    await credentialKey(env.SIGNING_ENCRYPTION_KEY),
    new TextEncoder().encode(JSON.stringify({ token: sourceToken }))
  );
  const envelope = `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(encrypted))}`;
  await env.DB.prepare(
    `INSERT INTO actions_signing_source_token(owner_id,repository_id,ciphertext,github_login,github_user_id,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(owner_id,repository_id) DO UPDATE SET ciphertext=excluded.ciphertext,github_login=excluded.github_login,github_user_id=excluded.github_user_id,updated_at=excluded.updated_at`
  )
    .bind(ownerId, repositoryId, envelope, account?.login ?? null, account?.id ?? null, Date.now())
    .run();
}

export async function removeSigningSourceCredential(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string
): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM actions_signing_source_token WHERE owner_id=? AND repository_id=?`
  )
    .bind(ownerId, repositoryId)
    .run();
}

/** Reads the saved source token's GitHub account, learning it once for tokens saved before it was recorded. */
export async function sourceTokenAccount(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string
): Promise<{
  configured: boolean;
  updatedAt: number | null;
  login: string | null;
  githubUserId: string | null;
}> {
  const row = await env.DB.prepare(
    `SELECT updated_at,github_login,github_user_id FROM actions_signing_source_token WHERE owner_id=? AND repository_id=?`
  )
    .bind(ownerId, repositoryId)
    .first<{ updated_at: number; github_login: string | null; github_user_id: string | null }>();
  let login = row?.github_login ?? null;
  let githubUserId = row?.github_user_id ?? null;
  if (row && (login === null || githubUserId === null)) {
    const token = await storedSourceCredential(env, ownerId, repositoryId);
    const account = token ? await githubTokenAccount(token).catch(() => null) : null;
    if (account) {
      login ??= account.login;
      githubUserId ??= account.id;
      await env.DB.prepare(
        `UPDATE actions_signing_source_token SET github_login=COALESCE(github_login,?),github_user_id=COALESCE(github_user_id,?) WHERE owner_id=? AND repository_id=? AND updated_at=?`
      )
        .bind(login, githubUserId, ownerId, repositoryId, row.updated_at)
        .run();
    }
  }
  return { configured: Boolean(row), updatedAt: row?.updated_at ?? null, login, githubUserId };
}

export async function signingSourceCredentialStatus(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string
) {
  const { configured, updatedAt, login } = await sourceTokenAccount(env, ownerId, repositoryId);
  return SigningSourceCredentialStatusSchema.parse({ configured, updatedAt, login });
}

export function testFlightBundle(profile: SigningProfile | null): string | null {
  if (
    !profile?.enabled ||
    profile.platform !== "ios" ||
    profile.policy.upload ||
    profile.policy.stage !== "ios_sign"
  )
    return null;
  return profile.policy.project.ios?.bundle_id || null;
}

export function signingProfileMetadata(profile: SigningProfile, approvedAt: number) {
  const { name, revision, platform, workflowOid, workflowPath, enabled } = profile;
  return SigningProfileMetadataSchema.parse({
    name,
    revision,
    platform,
    workflowOid,
    workflowPath,
    enabled,
    approvedAt,
    testFlight: !!testFlightBundle(profile),
    ...(profile.policy.project.android && { android: profile.policy.project.android }),
  });
}

export async function listApprovedProfiles(env: SigningEnv, ownerId: string, repositoryId: string) {
  const result = await env.DB.prepare(
    `SELECT profile_json,approved_at FROM actions_signing_profiles WHERE owner_id=? AND repository_id=? AND revoked_at IS NULL ORDER BY name`
  )
    .bind(ownerId, repositoryId)
    .all<{ profile_json: string; approved_at: number }>();
  return (result.results ?? []).flatMap((row) => {
    try {
      const profile = SigningProfileSchema.parse(JSON.parse(row.profile_json));
      return [signingProfileMetadata(profile, row.approved_at)];
    } catch {
      return [];
    }
  });
}

function assertRecentAuth(user: TrustedUser): void {
  if (!hasRecentAuth(user.recentAuthUntil)) throw new Error("recent_auth_required");
}

/** Reads a validated single-job signing workflow from the Runner repository at an exact blob. */
export async function readRunnerWorkflow(
  env: SigningEnv,
  user: TrustedUser,
  repositoryId: string,
  workflowOid: string,
  workflowPath: string
): Promise<string> {
  if (!/^[a-f0-9]{40}$/.test(workflowOid)) throw new Error("signing_workflow_invalid");
  const workflowUrl = new URL(
    `/repositories/${encodeURIComponent(repositoryId)}/file`,
    "https://git.internal"
  );
  workflowUrl.searchParams.set("ref", workflowOid);
  workflowUrl.searchParams.set("path", workflowPath);
  const workflowResponse = await env.GIT.fetch(
    new Request(workflowUrl, { headers: trustedHeaders(user) })
  );
  if (!workflowResponse.ok) {
    await workflowResponse.body?.cancel();
    throw new Error("signing_workflow_not_found");
  }
  const workflowFile = z
    .object({ data: GitFileSchema })
    .strict()
    .parse(await readJsonLimited(workflowResponse, 100_000));
  const workflowSource = workflowFile.data.content;
  if (
    workflowFile.data.binary ||
    workflowFile.data.path !== workflowPath ||
    typeof workflowSource !== "string" ||
    workflowSource.length > 65_536
  )
    throw new Error("signing_workflow_invalid");
  validateSingleSigningJob(workflowPath, workflowSource);
  return workflowSource;
}

export async function saveApprovedProfile(
  env: SigningEnv,
  user: TrustedUser,
  repositoryId: string,
  name: string
): Promise<SigningProfile & { approvedAt: number }> {
  assertRecentAuth(user);
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) throw new Error("signing_profile_name_invalid");
  const fileUrl = new URL(
    `/repositories/${encodeURIComponent(repositoryId)}/file`,
    "https://git.internal"
  );
  fileUrl.searchParams.set("ref", "main");
  fileUrl.searchParams.set("path", `.gitedge/signing/${name}.yml`);
  const fileResponse = await env.GIT.fetch(new Request(fileUrl, { headers: trustedHeaders(user) }));
  if (!fileResponse.ok) {
    await fileResponse.body?.cancel();
    throw new Error("signing_profile_file_unavailable");
  }
  const fileValue = z
    .object({ data: GitFileSchema })
    .strict()
    .parse(await readJsonLimited(fileResponse, 150_000));
  const content = fileValue.data.content;
  if (
    fileValue.data.binary ||
    typeof content !== "string" ||
    content.length > 100_000 ||
    fileValue.data.path !== `.gitedge/signing/${name}.yml`
  )
    throw new Error("signing_profile_file_invalid");
  const document = parseDocument(content, { schema: "core", uniqueKeys: true, strict: true });
  if (document.errors.length) throw new Error("signing_profile_file_invalid");
  return approveSigningProfileDocument(env, user, repositoryId, name, document.toJS());
}

/** Lets a caller make the profile switch conditional on its own state transition in the same batch. */
export interface ProfileActivationGuard {
  /** Statements that run first and make `condition` true when the activation may proceed. */
  before: D1PreparedStatement[];
  /** SQL boolean expression, with its parameters, that every profile statement is gated on. */
  condition: { sql: string; params: unknown[] };
  /** Statements that run last, after the profile switch. */
  after: D1PreparedStatement[];
}

/**
 * Validates a profile document against the Runner repository's workflow, computes its revision and
 * activates it, optionally gated by a guard built from the revision and activation time.
 */
export async function approveSigningProfileDocument(
  env: SigningEnv,
  user: TrustedUser,
  repositoryId: string,
  name: string,
  raw: unknown,
  guard?: (approved: SigningProfile, approvedAt: number) => ProfileActivationGuard
): Promise<SigningProfile & { approvedAt: number }> {
  assertRecentAuth(user);
  const profileFileSchema = SigningProfileSchema.omit({
    revision: true,
    policyDigest: true,
    workflowSource: true,
  }).extend({ workflowSource: z.string().max(65_536).optional() });
  const parsedFile = profileFileSchema.parse(raw);
  const parsed = { ...parsedFile, workflowSource: "" };
  const policy = SigningPolicySchema.parse(parsed.policy);
  const stage = policy.stage;
  if (
    (parsed.platform === "macos" && stage !== "sign") ||
    (parsed.platform === "windows" && stage !== "windows_sign") ||
    (parsed.platform === "ios" && stage !== "ios_sign") ||
    (parsed.platform === "android" && stage !== "android_sign")
  )
    throw new Error("signing_profile_stage_mismatch");
  if (parsed.name !== name) throw new Error("signing_profile_name_mismatch");
  const repository = await env.DB.prepare(
    `SELECT r.id,n.created_by FROM repositories r JOIN namespaces n ON n.id=r.namespace_id WHERE r.id=? AND r.system_kind='account_runner' AND r.visibility='private' AND r.created_by=? AND n.kind='personal' AND n.created_by=? AND r.archived=0 AND r.deleted_at IS NULL`
  )
    .bind(repositoryId, user.id, user.id)
    .first<{ id: string; created_by: string }>();
  if (!repository) throw new Error("signing_runner_unavailable");
  const workflowSource = await readRunnerWorkflow(
    env,
    user,
    repositoryId,
    parsed.workflowOid,
    parsed.workflowPath
  );
  const policyDigest = await digest(new TextEncoder().encode(JSON.stringify(parsed.policy)));
  const profile = SigningProfileSchema.parse({
    ...parsed,
    workflowSource,
    policyDigest,
    revision: "0".repeat(40),
  });
  const { revision: _revision, ...immutable } = profile;
  const revision = (await digest(new TextEncoder().encode(JSON.stringify(immutable)))).slice(7, 47);
  const approved = SigningProfileSchema.parse({
    ...parsed,
    workflowSource,
    policyDigest,
    revision,
  });
  const approvedAt = Date.now();
  const gate = guard?.(approved, approvedAt);
  const insertValues = [
    user.id,
    repositoryId,
    approved.name,
    approved.revision,
    JSON.stringify(approved),
    user.id,
    approvedAt,
  ];
  const upsert = `ON CONFLICT(owner_id,repository_id,name,revision) DO UPDATE SET profile_json=excluded.profile_json,approved_by=excluded.approved_by,approved_at=excluded.approved_at,revoked_at=NULL`;
  await env.DB.batch(
    gate
      ? [
          ...gate.before,
          env.DB.prepare(
            `UPDATE actions_signing_profiles SET revoked_at=? WHERE owner_id=? AND repository_id=? AND name=? AND revoked_at IS NULL AND ${gate.condition.sql}`
          ).bind(approvedAt, user.id, repositoryId, approved.name, ...gate.condition.params),
          env.DB.prepare(
            `INSERT INTO actions_signing_profiles(owner_id,repository_id,name,revision,profile_json,approved_by,approved_at) SELECT ?,?,?,?,?,?,? WHERE ${gate.condition.sql} ${upsert}`
          ).bind(...insertValues, ...gate.condition.params),
          ...gate.after,
        ]
      : [
          env.DB.prepare(
            `UPDATE actions_signing_profiles SET revoked_at=? WHERE owner_id=? AND repository_id=? AND name=? AND revoked_at IS NULL`
          ).bind(approvedAt, user.id, repositoryId, approved.name),
          env.DB.prepare(
            `INSERT INTO actions_signing_profiles(owner_id,repository_id,name,revision,profile_json,approved_by,approved_at) VALUES(?,?,?,?,?,?,?) ${upsert}`
          ).bind(...insertValues),
        ]
  );
  return { ...approved, approvedAt };
}

async function grantCredentials(
  env: SigningEnv,
  context: SigningMachineContext,
  profile: SigningProfile,
  ios: IosGrantBundles | undefined
) {
  if (
    profile.platform === "macos" &&
    (context.stage === "finalize" || context.stage === "dmg_finalize")
  )
    return {
      credentials: {},
      expiresAt: Math.min(context.leaseExpiresAt, Date.now() + 5 * 60_000),
    };
  const expiresAt = Math.min(context.leaseExpiresAt, Date.now() + 5 * 60_000);
  if (profile.platform === "windows") {
    const credentials = await storedCredentials(env, context, profile);
    if (!credentials) return null;
    const { tenant_id, client_id } = windowsCredentialsSchema.parse(credentials);
    return { credentials: { tenant_id, client_id }, expiresAt };
  }
  const key = await loadRemoteSigningKey(env, context, profile);
  if (!key) return null;
  const chain = chainToBase64(key.chain);
  if (profile.platform === "ios") {
    if (!ios) return null;
    const profiles = await iosGrantProfiles(env, context, profile, ios);
    if (!profiles) return null;
    // Provisioning through App Store Connect may take a while; the grant window starts afterwards.
    return {
      credentials: { chain, ...profiles },
      expiresAt: Math.min(context.leaseExpiresAt, Date.now() + 5 * 60_000),
    };
  }
  return { credentials: { chain }, expiresAt };
}

const IOS_PROFILE_RENEWAL_MS = 24 * 60 * 60_000;
export const MAX_APPLE_PROFILES = 256;

/** App Store Connect names allow only letters, digits and spaces. */
const appleBundleName = (bundleId: string) =>
  `GitEdge ${bundleId.replace(/[^A-Za-z0-9]+/g, " ")}`.slice(0, 64).trim();

export class IosProvisionError extends Error {}

/** The app profile and the profiles of exactly the requested extensions. */
async function iosGrantProfiles(
  env: SigningEnv,
  context: SigningMachineContext,
  profile: SigningProfile,
  { appBundle, bundles }: IosGrantBundles
): Promise<{ provisioning_profile: string; extension_profiles?: Record<string, string> } | null> {
  const settings = await appleTeamSettings(env, context.ownerId, context.repositoryId);
  if (!settings || settings.teamId !== profile.policy.teamId) return null;
  const profiles = await teamIosProfiles(env, context.ownerId, context.repositoryId, [
    appBundle,
    ...bundles,
  ]);
  const required = (id: string) => {
    const value = profiles.get(id);
    if (!value) throw new IosProvisionError("apple_profile_missing");
    return value;
  };
  return {
    provisioning_profile: required(appBundle),
    ...(bundles.length && {
      extension_profiles: Object.fromEntries(bundles.map((id) => [id, required(id)])),
    }),
  };
}

/** Team-stored development profiles for the bundle identifiers; missing or expiring ones are provisioned through App Store Connect. */
async function teamIosProfiles(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  bundleIds: string[]
): Promise<Map<string, string>> {
  const log = createLogger(env.LOG_LEVEL, { service: "actions-signing-credentials" });
  const rows = await env.DB.prepare(
    `SELECT bundle_id,profile,expires_at FROM actions_signing_apple_profiles WHERE owner_id=? AND repository_id=? AND bundle_id IN (${bundleIds.map(() => "?").join(",")})`
  )
    .bind(ownerId, repositoryId, ...bundleIds)
    .all<{ bundle_id: string; profile: string; expires_at: number | null }>();
  const renewBefore = Date.now() + IOS_PROFILE_RENEWAL_MS;
  const profiles = new Map(
    (rows.results ?? [])
      .filter((row) => row.expires_at === null || row.expires_at > renewBefore)
      .map((row) => [row.bundle_id, row.profile])
  );
  const missing = bundleIds.filter((id) => !profiles.has(id));
  if (!missing.length) return profiles;
  const credentials = await credentialEnvelopes(env, ownerId, repositoryId, [
    "apple-connect",
    "apple-development",
  ]);
  const connect = credentials.get("apple-connect");
  const development = credentials.get("apple-development");
  if (!connect || !development) {
    log.warn("signing-credentials:ios-profiles-missing", {
      count: missing.length,
      appleConnect: Boolean(connect),
    });
    throw new IosProvisionError("apple_credentials_missing");
  }
  const key = await openCredential(env, ownerId, repositoryId, "apple-connect", connect.ciphertext);
  const { certificate_p12, certificate_password } = await openCredential(
    env,
    ownerId,
    repositoryId,
    "apple-development",
    development.ciphertext
  );
  const result = await provisionIosDevelopmentProfiles({
    key,
    certificate: pkcs12LeafCertificate(certificate_p12, certificate_password),
    bundles: missing.map((identifier) => ({
      identifier,
      name: appleBundleName(identifier),
      capabilities: [],
    })),
  });
  if (!result.ok) {
    const code =
      result.code === "apple_connect_rejected" && result.step
        ? `apple_${result.step}_rejected`
        : result.code;
    log.warn("signing-credentials:ios-provision-failed", {
      code,
      step: result.step,
      reason: result.detail.match(/^[A-Z][A-Z0-9_.]{2,60}(?=:)/)?.[0],
    });
    throw new IosProvisionError(code);
  }
  const wanted = new Set(missing);
  const provisioned = result.profiles.filter(
    (item) => wanted.has(item.bundleId) && provisioningProfileSchema.safeParse(item.profile).success
  );
  for (const item of provisioned) profiles.set(item.bundleId, item.profile);
  const stored = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM actions_signing_apple_profiles WHERE owner_id=? AND repository_id=? AND bundle_id NOT IN (${missing.map(() => "?").join(",")})`
  )
    .bind(ownerId, repositoryId, ...missing)
    .first<{ total: number }>();
  // Profiles beyond the storage limit still serve this grant; they are provisioned again next time.
  if ((stored?.total ?? 0) + provisioned.length <= MAX_APPLE_PROFILES && provisioned.length) {
    const now = Date.now();
    await env.DB.batch(
      provisioned.map((item) =>
        env.DB.prepare(
          `INSERT INTO actions_signing_apple_profiles(owner_id,repository_id,bundle_id,profile,source,expires_at,updated_at) VALUES(?,?,?,?,'connect',?,?)
          ON CONFLICT(owner_id,repository_id,bundle_id) DO UPDATE SET profile=excluded.profile,source='connect',expires_at=excluded.expires_at,updated_at=excluded.updated_at`
        ).bind(ownerId, repositoryId, item.bundleId, item.profile, item.expiresAt, now)
      )
    );
  }
  log.info("signing-credentials:ios-provisioned", { count: provisioned.length });
  return profiles;
}

async function storedCredentials(
  env: SigningEnv,
  context: SigningMachineContext,
  profile: SigningProfile
): Promise<Record<string, unknown> | null> {
  return storedPlatformCredentials(env, context.ownerId, context.repositoryId, profile);
}

export async function storedPlatformCredentials(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  profile: SigningProfile
): Promise<Record<string, unknown> | null> {
  const row = await storedCredentialRow(env, ownerId, repositoryId, profile);
  if (!row) return null;
  try {
    return await row.credentials();
  } catch {
    return null;
  }
}

export interface StoredCredentialRow {
  /** Changes whenever any of the credentials it is composed of is replaced. */
  readonly version: string;
  /** Decrypts and validates the credentials; rejects on any failure. */
  credentials(): Promise<Record<string, unknown>>;
}

export async function openEnvelope(
  env: SigningEnv,
  envelope: string,
  aad: string
): Promise<unknown> {
  const [ivText, cipherText, extra] = envelope.split(".");
  if (!ivText || !cipherText || extra) throw new Error("signing_credentials_invalid");
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: base64ToBytes(ivText),
      additionalData: new TextEncoder().encode(aad),
    },
    await credentialKey(env.SIGNING_ENCRYPTION_KEY),
    base64ToBytes(cipherText)
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}

export async function sealEnvelope(env: SigningEnv, value: unknown, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
    await credentialKey(env.SIGNING_ENCRYPTION_KEY),
    new TextEncoder().encode(JSON.stringify(value))
  );
  return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(ciphertext))}`;
}

export async function appleTeamSettings(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string
): Promise<SigningAppleTeamSettings | null> {
  const row = await env.DB.prepare(
    `SELECT settings_json FROM actions_signing_apple_team WHERE owner_id=? AND repository_id=?`
  )
    .bind(ownerId, repositoryId)
    .first<{ settings_json: string }>();
  if (!row) return null;
  try {
    return SigningAppleTeamSettingsSchema.parse(JSON.parse(row.settings_json));
  } catch {
    return null;
  }
}

const PLATFORM_CREDENTIAL_KINDS = {
  ios: ["apple-development"],
  macos: ["apple-developer-id", "apple-connect"],
  windows: ["windows"],
  android: ["android"],
} as const satisfies Record<SigningPlatform, readonly SigningCredentialKind[]>;

/** Profile-scoped Android keys are bound to one immutable approval. */
export async function storedCredentialRow(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  profile: SigningProfile
): Promise<StoredCredentialRow | null> {
  if (
    profile.platform === "android" &&
    profile.policy.project.android?.credential_scope === "profile"
  ) {
    const row = await env.DB.prepare(
      `SELECT ciphertext,updated_at FROM actions_signing_credentials WHERE owner_id=? AND repository_id=? AND profile_revision=? AND platform='android'`
    )
      .bind(ownerId, repositoryId, profile.revision)
      .first<{ ciphertext: string; updated_at: number }>();
    if (!row) return null;
    return {
      version: `android-profile@${row.updated_at}`,
      credentials: async () =>
        androidCredentialsSchema.parse(
          await openEnvelope(
            env,
            row.ciphertext,
            androidProfileAad(ownerId, repositoryId, profile.revision)
          )
        ),
    };
  }
  if (profile.platform === "ios" || profile.platform === "macos") {
    const settings = await appleTeamSettings(env, ownerId, repositoryId);
    if (!settings || settings.teamId !== profile.policy.teamId) return null;
  }
  const kinds = PLATFORM_CREDENTIAL_KINDS[profile.platform];
  const rows = await credentialEnvelopes(env, ownerId, repositoryId, kinds);
  if (kinds.some((kind) => !rows.has(kind))) return null;
  const open = <K extends SigningCredentialKind>(kind: K) =>
    openCredential(env, ownerId, repositoryId, kind, rows.get(kind)!.ciphertext);
  return {
    version: kinds.map((kind) => `${kind}@${rows.get(kind)!.updatedAt}`).join(","),
    credentials: async (): Promise<Record<string, unknown>> => {
      if (profile.platform === "macos") {
        const [certificate, notarization] = await Promise.all([
          open("apple-developer-id"),
          open("apple-connect"),
        ]);
        return { ...certificate, notarization };
      }
      return open(kinds[0]);
    },
  };
}

async function verifyNotarization(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  profile: SigningProfile,
  raw: unknown
): Promise<"Accepted" | "In Progress" | "Invalid" | "Rejected"> {
  if (profile.platform !== "macos") return "Rejected";
  const report = macosVerificationSchema.parse(raw);
  if (report.stage !== "sign" && report.stage !== "dmg_sign") return "Rejected";
  const credentials = await storedPlatformCredentials(env, ownerId, repositoryId, profile);
  if (!credentials) return "Rejected";
  return appleNotarizationStatus(credentials, report.notarization_id, report.notary_archive_sha256);
}

export async function appleConnectToken(credentials: Record<string, unknown>): Promise<string> {
  const value = macosCredentialsSchema.parse(credentials).notarization;
  const pem = value.private_key.replace(
    /-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,
    ""
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    base64ToBytes(pem),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const header = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify({ alg: "ES256", kid: value.key_id, typ: "JWT" }))
  );
  const now = Math.floor(Date.now() / 1000);
  const payload = bytesToBase64Url(
    new TextEncoder().encode(
      JSON.stringify({ iss: value.issuer_id, aud: "appstoreconnect-v1", iat: now, exp: now + 300 })
    )
  );
  const signingInput = `${header}.${payload}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      new TextEncoder().encode(signingInput)
    )
  );
  return `${signingInput}.${bytesToBase64Url(signature)}`;
}

export async function boundedJson(response: Response, limit: number): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("notary_service_unavailable");
  }
  const value = await readJsonLimited(response, limit);
  if (value === null) throw new Error("notary_response_invalid");
  return value;
}
async function appleNotarizationStatus(
  credentials: Record<string, unknown>,
  id: string,
  expectedSha: string,
  diagnostics?: (issues: Array<{ message: string; path?: string; architecture?: string }>) => void
): Promise<"Accepted" | "In Progress" | "Invalid" | "Rejected"> {
  const token = await appleConnectToken(credentials);
  const getJson = async (suffix = "") => {
    const response = await fetch(
      `https://appstoreconnect.apple.com/notary/v2/submissions/${encodeURIComponent(id)}${suffix}`,
      {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      }
    );
    return boundedJson(response, suffix ? 2_097_152 : 262_144);
  };
  const status = z
    .object({
      data: z.object({
        id: z.uuid(),
        attributes: z.object({
          status: z.enum(["Accepted", "Invalid", "Rejected", "In Progress"]),
        }),
      }),
    })
    .parse(await getJson());
  if (status.data.id.toLowerCase() !== id.toLowerCase()) throw new Error("notary_id_mismatch");
  if (
    status.data.attributes.status === "In Progress" ||
    (!diagnostics && ["Invalid", "Rejected"].includes(status.data.attributes.status))
  )
    return status.data.attributes.status;
  const logs = z
    .object({ data: z.object({ attributes: z.object({ developerLogUrl: z.url() }) }) })
    .parse(await getJson("/logs"));
  const logUrl = new URL(logs.data.attributes.developerLogUrl);
  if (
    logUrl.protocol !== "https:" ||
    logUrl.port ||
    logUrl.username ||
    logUrl.password ||
    !/(?:^|\.)(?:apple\.com|amazonaws\.com)$/.test(logUrl.hostname)
  )
    throw new Error("notary_log_url_invalid");
  const logResponse = await fetch(logUrl, {
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const log = z
    .object({
      jobId: z.uuid().optional(),
      sha256: z
        .string()
        .regex(/^[a-f0-9]{64}$/i)
        .optional(),
    })
    .passthrough()
    .parse(await boundedJson(logResponse, 2_097_152));
  if (
    (log.jobId && log.jobId.toLowerCase() !== id.toLowerCase()) ||
    log.sha256?.toLowerCase() !== expectedSha.toLowerCase()
  )
    throw new Error("notary_log_mismatch");
  if (diagnostics)
    diagnostics(
      z
        .array(
          z.object({
            message: z.string().max(2048),
            path: z.string().max(1024).nullish(),
            architecture: z.string().max(64).nullish(),
          })
        )
        .max(100)
        .nullish()
        .parse(log.issues)
        ?.map(({ message, path, architecture }) => ({
          message: message.replace(/https?:\/\/\S+/gi, "[url]"),
          ...(path ? { path: path.replace(/https?:\/\/\S+/gi, "[url]") } : {}),
          ...(architecture
            ? { architecture: architecture.replace(/https?:\/\/\S+/gi, "[url]") }
            : {}),
        })) ?? []
    );
  return status.data.attributes.status;
}

export async function notarizationDiagnostics(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  profile: SigningProfile,
  raw: unknown
) {
  if (profile.platform !== "macos" || !raw) return null;
  const report = macosVerificationSchema.parse(raw);
  if (report.stage !== "sign" && report.stage !== "dmg_sign") return null;
  const credentials = await storedPlatformCredentials(env, ownerId, repositoryId, profile);
  if (!credentials) return null;
  let issues: Array<{ message: string; path?: string; architecture?: string }> = [];
  const status = await appleNotarizationStatus(
    credentials,
    report.notarization_id,
    report.notary_archive_sha256,
    (value) => {
      issues = value;
    }
  );
  return { status, issues };
}

const reportContextSchema = z.object({
  request_id: z.uuid(),
  generation: z.number().int().positive(),
  input_digest: z.string(),
  recipe_sha: z.string(),
  policy_digest: z.string(),
});

async function verifyOutput(
  env: SigningEnv,
  context: SigningMachineContext,
  profile: SigningProfile,
  platform: SigningPlatform,
  sourceDigest: string,
  sourceCommitOid: string,
  version: string,
  outputDigest: string,
  outputSize: number,
  raw: unknown
): Promise<boolean> {
  if (
    profile.platform !== platform ||
    outputSize < 1 ||
    outputSize > profile.policy.project.max_artifact_bytes ||
    !sha.test(profile.workflowOid) ||
    !archiveDigest.safeParse(outputDigest).success
  )
    return false;
  const project = profile.policy.project;
  if (platform === "windows") {
    const parsed = windowsVerificationSchema.safeParse(raw);
    const fields = reportContextSchema.safeParse(raw);
    const recipe = project.windows;
    const azure = profile.policy.azure;
    if (!parsed.success || !fields.success || !recipe || !azure) return false;
    const report = parsed.data;
    const names = report.files.map((file) => file.path);
    let filesMatch: boolean;
    if (recipe.installer === "none") {
      filesMatch = names.every((name) => signedFileName.safeParse(name).success);
    } else {
      const expectedFiles =
        recipe.installer === "squirrel"
          ? ["product.exe", "RELEASES"]
          : recipe.portable
            ? ["product.exe", "product-portable.exe"]
            : ["product.exe"];
      const nupkg = names.filter((name) => /^[A-Za-z0-9][A-Za-z0-9_.-]*-full\.nupkg$/.test(name));
      filesMatch =
        expectedFiles.every((name) => names.includes(name)) &&
        names.length === expectedFiles.length + (recipe.installer === "squirrel" ? 1 : 0) &&
        nupkg.length === (recipe.installer === "squirrel" ? 1 : 0);
    }
    return (
      fields.data.request_id === context.requestId &&
      fields.data.generation === context.generation &&
      fields.data.input_digest === sourceDigest &&
      fields.data.recipe_sha === profile.workflowOid &&
      fields.data.policy_digest === profile.policyDigest &&
      report.bundle_id === recipe.bundle_id &&
      report.version === version &&
      report.architecture === recipe.architecture &&
      report.subject === azure.subject &&
      filesMatch
    );
  }
  if (platform === "android") {
    const parsed = androidVerificationSchema.safeParse(raw);
    const fields = reportContextSchema.safeParse(raw);
    const recipe = project.android;
    if (!parsed.success || !fields.success || !recipe) return false;
    const report = parsed.data;
    return (
      fields.data.request_id === context.requestId &&
      fields.data.generation === context.generation &&
      fields.data.input_digest === sourceDigest &&
      fields.data.recipe_sha === profile.workflowOid &&
      fields.data.policy_digest === profile.policyDigest &&
      report.source_sha === sourceCommitOid &&
      report.package_name === recipe.package_name &&
      report.certificate_sha256 === recipe.certificate_sha256 &&
      report.version === version
    );
  }
  if (platform === "ios") {
    const parsed = iosVerificationSchema.safeParse(raw);
    const fields = reportContextSchema.safeParse(raw);
    const recipe = project.ios;
    if (!parsed.success || !fields.success || !recipe) return false;
    const report = parsed.data;
    return (
      fields.data.request_id === context.requestId &&
      fields.data.generation === context.generation &&
      fields.data.input_digest === sourceDigest &&
      fields.data.recipe_sha === profile.workflowOid &&
      fields.data.policy_digest === profile.policyDigest &&
      report.source_sha === sourceCommitOid &&
      (profile.policy.upload === "derived"
        ? report.bundle_id.startsWith(`${recipe.bundle_id}.`)
        : report.bundle_id === recipe.bundle_id) &&
      report.version === version &&
      report.team_id === profile.policy.teamId &&
      Date.parse(report.certificate_expiration) > Date.now() &&
      Date.parse(report.profile_expiration) > Date.now()
    );
  }
  const parsed = macosVerificationSchema.safeParse(raw);
  const fields = reportContextSchema.safeParse(raw);
  const recipe = project.macos;
  if (!parsed.success || !fields.success || !recipe) return false;
  const report = parsed.data;
  const finalStage = report.stage === "finalize" || report.stage === "dmg_finalize";
  const expectedPath =
    report.stage === "sign"
      ? "signed.tar.gz"
      : report.stage === "finalize"
        ? "product.zip"
        : report.stage === "dmg_sign"
          ? "signed.dmg"
          : "product.dmg";
  const filesValid =
    report.files[0].path === expectedPath && report.files[0].size <= project.max_artifact_bytes;
  if (!filesValid) return false;
  if (finalStage) {
    const credentials = await storedCredentials(env, context, profile);
    if (
      !credentials ||
      (await appleNotarizationStatus(
        credentials,
        report.notarization_id,
        report.notary_archive_sha256
      )) !== "Accepted"
    )
      return false;
  }
  return (
    fields.data.request_id === context.requestId &&
    fields.data.generation === context.generation &&
    report.stage === context.stage &&
    fields.data.input_digest === sourceDigest &&
    fields.data.recipe_sha === profile.workflowOid &&
    fields.data.policy_digest === profile.policyDigest &&
    report.version === version &&
    report.team_id === profile.policy.teamId &&
    report.bundle_id === recipe.bundle_id &&
    report.architecture === recipe.architecture &&
    report.files[0].path === expectedPath &&
    (recipe.profile !== "electron" || report.asar_integrity_verified) &&
    (finalStage
      ? report.notarization_status === "Accepted" &&
        report.gatekeeper_verified &&
        report.staple_verified
      : report.notarization_status === "Submitted" &&
        !report.gatekeeper_verified &&
        !report.staple_verified)
  );
}

export function createSigningExecutionHooks(
  env: SigningEnv,
  deps: Pick<SigningExecutionHooks, "enqueue">
): SigningExecutionHooks {
  return {
    ...deps,
    verifyNotarization: (ownerId, repositoryId, profile, report) =>
      verifyNotarization(env, ownerId, repositoryId, profile, report),
    loadApprovedProfile: (user, repositoryId, name) =>
      readProfile(env, user.id, repositoryId, name),
    verifySource: async (user, repositoryId, profile, submission, runIdentity, audience) =>
      verifySource(env, user.id, repositoryId, submission, profile, runIdentity, audience),
    verifySourceCurrent: (ownerId, repositoryId, profile, input) =>
      verifySourceCurrent(env, ownerId, repositoryId, input, profile),
    authorizeCredentials: (context, profile, ios) => grantCredentials(env, context, profile, ios),
    verifyOutput: ({
      context,
      profile,
      platform,
      sourceDigest,
      sourceCommitOid,
      version,
      outputDigest,
      outputSize,
      report,
    }) =>
      verifyOutput(
        env,
        context,
        profile,
        platform,
        sourceDigest,
        sourceCommitOid,
        version,
        outputDigest,
        outputSize,
        report
      ),
  };
}

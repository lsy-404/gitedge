import {
  SigningMachineContextSchema,
  SigningPlatformSchema,
  SigningProfileSchema,
  SigningCredentialKindSchema,
  SigningAppleTeamSettingsSchema,
  SigningTestFlightInputSchema,
  SigningTesterActionSchema,
  SigningApplicationSchema,
  SigningReconcileDispatchSchema,
  SigningRequestSchema,
  SigningTrustedSourceAddSchema,
  SigningTrustedSourceRemoveSchema,
  SigningRetryInputSchema,
  SigningIpaUploadInputSchema,
  SigningApkUploadInputSchema,
  SIGNING_UPLOAD_SOURCE,
  type SigningProfile,
  type SigningSubmission,
  SigningStageSchema,
  SigningSubmissionSchema,
} from "../../../../packages/contracts/src/signing";
import { z } from "zod";
import { waitUntil } from "cloudflare:workers";
import { type TrustedUser } from "../../../../packages/contracts/src/index";
import { hasRecentAuth } from "../../../../packages/contracts/src/security";
import { dataResponse, errorResponse } from "../../../../src/worker/common/http";
import { createLogger } from "../../../../src/worker/common/logger";
import { SigningCoordinator, coordinator, previousStage } from "./coordinator";
import {
  signingArtifactResponse,
  signingIosDistributionResponse,
  signingObjectKey,
  signingOutputAvailable,
  signingRequestState,
  signingSharePath,
} from "./output";
import type { IosGrantBundles, SigningEnv, SigningExecutionHooks } from "./types";
import { REMOTE_OPERATIONS, handleRemoteOperation } from "./remote";
import { handleAppleRemote } from "./apple-remote-signer";
import { openTestFlight, signingTestFlight } from "./testflight";
import { changeTesters, signingTesters } from "./testflight-testers";
import { attemptPublishDispatch, recordPublishDispatch } from "./publish";
import {
  ApplicationError,
  addTrustedSource,
  appleProfileRemoveSchema,
  appleProfilesUploadSchema,
  appleTeamStatus,
  applySigningApplication,
  approveApplication,
  approveUploadProfile,
  listApplications,
  provisionApplication,
  rejectApplication,
  removeAppleProfile,
  removeTrustedSource,
  saveAppleTeamSettings,
  trustedSources,
  uploadAppleProfiles,
} from "./applications";
import {
  IosProvisionError,
  installSigningCredential,
  setAndroidProfileCredential,
  removeAndroidProfileCredential,
  readProfile,
  storedCredentialRow,
  installSigningSourceCredential,
  listApprovedProfiles,
  signingProfileMetadata,
  removeSigningCredential,
  removeSigningSourceCredential,
  saveApprovedProfile,
  signingCredentialsStatus,
  signingSourceCredentialStatus,
  notarizationDiagnostics,
} from "./services";
import {
  accessTokenAllows,
  accessTokenAllowsRepository,
} from "../../../../packages/contracts/src/access-tokens";
import { readJsonLimited } from "../../../../src/worker/common/readText";
import {
  iosAuthorizeInputSchema,
  manifestSchema,
} from "../../../../packages/contracts/signing-native.mjs";
export { createSigningExecutionHooks, listApprovedProfiles, saveApprovedProfile } from "./services";

export { SigningCoordinator };
export type { SigningEnv, SigningExecutionHooks, SigningQueueInput } from "./types";

const createdResponseSchema = z
  .object({
    request: SigningRequestSchema,
    created: z.boolean(),
    dispatch: z
      .object({
        profile: SigningProfileSchema,
        submission: SigningSubmissionSchema,
        generation: z.number().int().positive(),
        nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      })
      .strict(),
  })
  .strict();
const boundResponseSchema = z.object({ bound: z.boolean() }).strict();

export async function reconcileSigningRequests(
  env: SigningEnv,
  hooks: SigningExecutionHooks
): Promise<{ queued: number; skipped: number; failed: number }> {
  const candidates = await env.DB.prepare(
    `SELECT s.request_id AS requestId,s.owner_id AS ownerId,s.repository_id AS repositoryId,s.run_id AS runId,
    s.profile_revision AS profileRevision,s.platform,s.last_reconciled_at AS lastReconciledAt,
    r.status,r.conclusion,r.lease_expires_at AS leaseExpiresAt
    FROM actions_signing_runs s JOIN actions_runner_runs r ON r.run_id=s.run_id
    JOIN actions_signing_profiles p ON p.owner_id=s.owner_id AND p.repository_id=s.repository_id AND p.revision=s.profile_revision
    WHERE s.reconcile_state='pending' AND p.revoked_at IS NULL AND (
        (r.status='completed' AND COALESCE(r.conclusion,'')!='success')
        OR (r.status IN ('queued','running') AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at<=${Date.now()})
        OR (s.platform='macos' AND (
          (s.stage='sign' AND r.status='completed' AND r.conclusion='success')
          OR (s.stage='finalize' AND (r.status IN ('queued','running') OR (r.status='completed' AND r.conclusion='success' AND json_extract(p.profile_json,'$.policy.project.macos.output_format')='dmg')))
          OR (s.stage='dmg_sign' AND (r.status IN ('queued','running') OR (r.status='completed' AND r.conclusion='success')))
          OR (s.stage='dmg_finalize' AND r.status IN ('queued','running'))
        ))
      )
      AND NOT EXISTS (SELECT 1 FROM actions_signing_runs newer WHERE newer.request_id=s.request_id AND newer.owner_id=s.owner_id
        AND (newer.generation>s.generation OR (newer.generation=s.generation AND newer.created_at>s.created_at)))
  ORDER BY COALESCE(s.last_reconciled_at,0),s.created_at DESC LIMIT 20`
  ).all<{
    requestId: string;
    ownerId: string;
    repositoryId: string;
    runId: string;
    profileRevision: string;
    platform: string;
    lastReconciledAt: number | null;
    status: string;
    conclusion: string | null;
    leaseExpiresAt: number | null;
  }>();
  const seen = new Set<string>();
  let queued = 0,
    skipped = 0,
    failed = 0;
  for (const candidate of candidates.results ?? []) {
    const key = `${candidate.ownerId}:${candidate.requestId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const touched = await env.DB.prepare(
        `UPDATE actions_signing_runs SET last_reconciled_at=?
        WHERE request_id=? AND owner_id=? AND last_reconciled_at IS ? AND reconcile_state='pending'`
      )
        .bind(
          Date.now(),
          candidate.requestId,
          candidate.ownerId,
          candidate.lastReconciledAt ?? null
        )
        .run();
      if (touched.meta.changes === 0) {
        skipped++;
        continue;
      }
      const stub = coordinator(env, candidate.ownerId);
      const leaseExpired =
        candidate.status !== "completed" &&
        candidate.leaseExpiresAt !== null &&
        candidate.leaseExpiresAt <= Date.now();
      if (
        (candidate.status === "completed" && candidate.conclusion !== "success") ||
        leaseExpired
      ) {
        const failureResponse = await stub.fetch(
          new Request(
            `https://signing.internal/fail-run/${encodeURIComponent(candidate.requestId)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ownerId: candidate.ownerId,
                repositoryId: candidate.repositoryId,
                runId: candidate.runId,
                conclusion: leaseExpired ? "lease_expired" : (candidate.conclusion ?? "failed"),
              }),
            }
          )
        );
        const failure = z.object({ failed: z.boolean() }).parse(await failureResponse.json());
        if (!failureResponse.ok || !failure.failed)
          throw new Error("signing_run_failure_state_failed");
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE actions_runner_runs SET status='completed',conclusion='failure',completed_at=?,log='Signing runner lease expired' WHERE run_id=? AND status IN ('queued','running')"
          ).bind(Date.now(), candidate.runId),
          env.DB.prepare(
            "UPDATE actions_signing_runs SET reconcile_state='failed' WHERE request_id=? AND owner_id=? AND run_id=?"
          ).bind(candidate.requestId, candidate.ownerId, candidate.runId),
        ]);
        if (candidate.conclusion === "cancelled") await stub.releaseSource(candidate.requestId);
        failed++;
        continue;
      }
      const profileRow = await env.DB.prepare(
        `SELECT 1 AS active FROM actions_signing_profiles
        WHERE owner_id=? AND repository_id=? AND revision=? AND revoked_at IS NULL`
      )
        .bind(candidate.ownerId, candidate.repositoryId, candidate.profileRevision)
        .first<{ active: number }>();
      SigningPlatformSchema.parse(candidate.platform);
      if (!profileRow) {
        skipped++;
        continue;
      }
      const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "");
      const preparedResponse = await stub.fetch(
        new Request(
          `https://signing.internal/prepare-next-stage/${encodeURIComponent(candidate.requestId)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ownerId: candidate.ownerId,
              repositoryId: candidate.repositoryId,
              nonce,
            }),
          }
        )
      );
      const preparedBody = z
        .object({
          data: z
            .object({
              request: SigningRequestSchema,
              dispatch: SigningReconcileDispatchSchema.nullable(),
            })
            .strict()
            .nullable(),
        })
        .strict()
        .parse(await readJsonLimited(preparedResponse, 131_072));
      if (!preparedResponse.ok) throw new Error("signing_stage_prepare_failed");
      if (preparedBody.data?.request.state === "failed") {
        const uploadResponse = await stub.fetch(
          new Request(
            `https://signing.internal/expired-upload/${encodeURIComponent(candidate.requestId)}`,
            {
              headers: {
                "X-Signing-Owner": candidate.ownerId,
                "X-Signing-Repository": candidate.repositoryId,
              },
            }
          )
        );
        const uploadBody = z
          .object({ upload: z.object({ key: z.string(), uploadId: z.string() }).nullable() })
          .strict()
          .parse(await readJsonLimited(uploadResponse, 4096));
        if (uploadBody.upload) {
          try {
            await env.SIGNING_ARTIFACTS.resumeMultipartUpload(
              uploadBody.upload.key,
              uploadBody.upload.uploadId
            ).abort();
          } catch (error) {
            console.warn(
              JSON.stringify({
                event: "signing_expired_multipart_abort_failed",
                requestId: candidate.requestId,
                errorType: error instanceof Error ? error.name : "unknown",
              })
            );
          }
        }
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE actions_runner_runs SET status='completed',conclusion='failure',completed_at=?,log='Signing request expired' WHERE run_id=? AND status IN ('queued','running')"
          ).bind(Date.now(), candidate.runId),
          env.DB.prepare(
            "UPDATE actions_signing_runs SET reconcile_state='failed' WHERE request_id=? AND owner_id=? AND run_id=?"
          ).bind(candidate.requestId, candidate.ownerId, candidate.runId),
        ]);
        failed++;
        continue;
      }
      const dispatch = preparedBody.data?.dispatch;
      if (!dispatch) {
        skipped++;
        continue;
      }
      if (
        !(await hooks.verifySourceCurrent(
          candidate.ownerId,
          candidate.repositoryId,
          dispatch.profile,
          dispatch.submission
        ))
      ) {
        const failedResponse = await stub.fetch(
          new Request(
            `https://signing.internal/fail-source/${encodeURIComponent(candidate.requestId)}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ownerId: candidate.ownerId,
                repositoryId: candidate.repositoryId,
              }),
            }
          )
        );
        const failureResult = z.object({ failed: z.boolean() }).parse(await failedResponse.json());
        if (!failedResponse.ok || !failureResult.failed)
          throw new Error("signing_source_failure_state_failed");
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE actions_runner_runs SET status='completed',conclusion='failure',completed_at=?,log='Signing source changed' WHERE run_id=? AND status IN ('queued','running')"
          ).bind(Date.now(), candidate.runId),
          env.DB.prepare(
            "UPDATE actions_signing_runs SET reconcile_state='failed' WHERE request_id=? AND owner_id=? AND run_id=?"
          ).bind(candidate.requestId, candidate.ownerId, candidate.runId),
        ]);
        await stub.releaseSource(candidate.requestId);
        failed++;
        continue;
      }
      if (dispatch.stage === "finalize" || dispatch.stage === "dmg_finalize") {
        const status = await hooks.verifyNotarization(
          candidate.ownerId,
          candidate.repositoryId,
          dispatch.profile,
          dispatch.previousVerification
        );
        if (status !== "Accepted") {
          if (status === "Invalid" || status === "Rejected") {
            const failedResponse = await stub.fetch(
              new Request(
                `https://signing.internal/fail-notarization/${encodeURIComponent(candidate.requestId)}`,
                {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    ownerId: candidate.ownerId,
                    repositoryId: candidate.repositoryId,
                  }),
                }
              )
            );
            const failedBody = z.object({ failed: z.boolean() }).parse(await failedResponse.json());
            if (!failedResponse.ok || !failedBody.failed)
              throw new Error("signing_notary_rejection_state_failed");
            await env.DB.prepare(
              `UPDATE actions_signing_runs SET reconcile_state='failed' WHERE request_id=? AND owner_id=? AND run_id=(
              SELECT run_id FROM actions_signing_runs WHERE request_id=? AND owner_id=? ORDER BY created_at DESC LIMIT 1)`
            )
              .bind(candidate.requestId, candidate.ownerId, candidate.requestId, candidate.ownerId)
              .run();
            await stub.releaseSource(candidate.requestId);
          }
          skipped++;
          continue;
        }
      }
      const run = await hooks.enqueue({
        requestId: candidate.requestId,
        ownerId: candidate.ownerId,
        repositoryId: candidate.repositoryId,
        workflowOid: dispatch.profile.workflowOid,
        workflowPath: dispatch.profile.workflowPath,
        workflowSource: dispatch.profile.workflowSource,
        stage: dispatch.stage,
        inputDigest: dispatch.inputDigest,
        platform: dispatch.profile.platform,
        generation: dispatch.generation,
        nonce: dispatch.nonce,
        timeoutMinutes: dispatch.profile.timeoutMinutes,
        sourceDigest: dispatch.submission.sourceDigest,
        profileRevision: dispatch.profile.revision,
      });
      const boundResponse = await stub.fetch(
        new Request(
          `https://signing.internal/bind-run/${encodeURIComponent(candidate.requestId)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ownerId: candidate.ownerId,
              repositoryId: candidate.repositoryId,
              runId: run.runId,
            }),
          }
        )
      );
      const bound = z.object({ bound: z.boolean() }).parse(await boundResponse.json());
      if (!bound.bound) throw new Error("signing_stage_bind_failed");
      queued++;
    } catch (error) {
      failed++;
      console.warn(
        JSON.stringify({
          event: "signing_reconcile_failed",
          requestId: candidate.requestId,
          errorType: error instanceof Error ? error.name : "unknown",
        })
      );
    }
  }
  return { queued, skipped, failed };
}

const RECENT_SIGNING_LIMIT = 50;

async function ownedRunnerRepository(env: SigningEnv, userId: string, repositoryId?: string) {
  const sql = `SELECT r.id,r.namespace_id,r.created_by,r.visibility,r.archived,r.deleted_at,
      r.actions_enabled,r.actions_runner_enabled,n.kind,n.created_by AS namespace_owner
    FROM repositories r JOIN namespaces n ON n.id=r.namespace_id
    WHERE r.system_kind='account_runner' AND n.kind='personal' AND n.created_by=? AND r.created_by=n.created_by
      AND r.visibility='private' AND r.archived=0 AND r.deleted_at IS NULL AND r.actions_enabled=1 AND r.actions_runner_enabled=1
      ${repositoryId ? "AND r.id=?" : ""} LIMIT 1`;
  return repositoryId
    ? env.DB.prepare(sql).bind(userId, repositoryId).first<{ id: string; namespace_id: string }>()
    : env.DB.prepare(sql).bind(userId).first<{ id: string; namespace_id: string }>();
}

async function bodyResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.ok) throw new Error("signing_state_unavailable");
  return schema.parse(await readJsonLimited(response, 131_072));
}

function recentHumanError(user: TrustedUser): Response | null {
  if (user.job || user.agentSession || user.token)
    return errorResponse(403, "forbidden", "An account owner session is required.");
  if (!hasRecentAuth(user.recentAuthUntil))
    return errorResponse(403, "reauth_required", "Confirm your identity to continue.");
  return null;
}

function humanSessionError(user: TrustedUser): Response | null {
  return user.job || user.agentSession || user.token
    ? errorResponse(403, "forbidden", "An account owner session is required.")
    : null;
}

function runnerAccess(user: TrustedUser, repositoryId: string, write: boolean): boolean {
  if (user.agentSession) return false;
  if (!user.token) return !user.job;
  if (user.job && user.job.repositoryId !== repositoryId) return false;
  const needed = write ? "repo:write" : "repo:read";
  return (
    accessTokenAllows(user.token, needed) && accessTokenAllowsRepository(user.token, repositoryId)
  );
}

async function verifiedObject(
  env: SigningEnv,
  key: string,
  digest: string,
  size: number
): Promise<boolean> {
  const object = await env.SIGNING_ARTIFACTS.get(key);
  if (!object || object.size !== size) {
    await object?.body.cancel();
    return false;
  }
  const sink = new crypto.DigestStream("SHA-256");
  await object.body.pipeTo(sink);
  const actual = Array.from(new Uint8Array(await sink.digest), (value) =>
    value.toString(16).padStart(2, "0")
  ).join("");
  return `sha256:${actual}` === digest;
}

async function acceptSigningSource(
  env: SigningEnv,
  user: TrustedUser,
  repositoryId: string,
  profile: SigningProfile,
  submission: SigningSubmission,
  idempotencyKey: string,
  _hooks: SigningExecutionHooks
): Promise<Response> {
  const generation = 1;
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

  const stub = coordinator(env, user.id);
  const created = await bodyResponse(
    await stub.fetch(
      new Request("https://signing.internal/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          ownerId: user.id,
          repositoryId,
          idempotencyKey,
          profile,
          submission,
          generation,
          nonce,
        }),
      })
    ),
    createdResponseSchema
  );
  if (!created.created && created.request.state !== "accepted")
    return dataResponse({ request: created.request }, 200);
  if (
    created.request.profileRevision !== profile.revision ||
    created.dispatch.profile.revision !== profile.revision
  )
    return errorResponse(
      409,
      "conflict",
      "The approved profile changed after this request was accepted."
    );
  const transfer = await stub.sourceUpload(created.request.id, user.id, repositoryId);
  if (transfer.uploadId === "pending") {
    const upload = await env.SIGNING_ARTIFACTS.createMultipartUpload(transfer.key);
    try {
      const bound = await stub.bindSourceUpload(
        created.request.id,
        user.id,
        repositoryId,
        upload.uploadId
      );
      if (bound.uploadId !== upload.uploadId) await upload.abort();
    } catch (error) {
      await upload.abort();
      throw error;
    }
  }
  return dataResponse(
    {
      request: created.request,
      source: {
        partSize: transfer.partSize,
        partCount: transfer.partCount,
        receivedParts: transfer.receivedParts,
      },
    },
    created.created ? 202 : 200
  );
}

async function queueSigningSource(
  env: SigningEnv,
  user: TrustedUser,
  repositoryId: string,
  id: string,
  hooks: SigningExecutionHooks
): Promise<Response> {
  const stub = coordinator(env, user.id);
  const plan = await stub.sourceCompletion(id, user.id, repositoryId);
  const accepted = plan.dispatch;
  const current = await hooks.loadApprovedProfile(user, repositoryId, accepted.profile.name);
  if (
    !current ||
    !current.enabled ||
    current.revision !== accepted.profile.revision ||
    !(await hooks.verifySourceCurrent(user.id, repositoryId, current, accepted.submission))
  )
    return errorResponse(
      409,
      "signing_source_changed",
      "The approved profile or source run is no longer valid."
    );
  const created = { request: plan.request, created: true };
  if (plan.uploadId !== "complete") {
    try {
      await env.SIGNING_ARTIFACTS.resumeMultipartUpload(plan.key, plan.uploadId).complete(
        plan.parts
      );
    } catch {
      if (!(await env.SIGNING_ARTIFACTS.head(plan.key)))
        throw new Error("signing_source_completion_unavailable");
    }
  }
  if (!(await verifiedObject(env, plan.key, plan.request.sourceDigest, plan.request.sourceSize))) {
    await stub.releaseSource(id);
    return errorResponse(
      422,
      "signing_source_digest_mismatch",
      "The source archive did not match its digest and size."
    );
  }
  await stub.markSourceComplete(id, user.id, repositoryId);
  const queued = await hooks.enqueue({
    requestId: created.request.id,
    ownerId: user.id,
    repositoryId,
    workflowOid: accepted.profile.workflowOid,
    workflowPath: accepted.profile.workflowPath,
    workflowSource: accepted.profile.workflowSource,
    stage: SigningStageSchema.parse(accepted.profile.policy.stage),
    inputDigest: accepted.submission.sourceDigest,
    platform: accepted.profile.platform,
    generation: accepted.generation,
    nonce: accepted.nonce,
    timeoutMinutes: accepted.profile.timeoutMinutes,
    sourceDigest: accepted.submission.sourceDigest,
    profileRevision: accepted.profile.revision,
  });

  const bound = await bodyResponse(
    await stub.fetch(
      new Request(`https://signing.internal/bind-run/${created.request.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ownerId: user.id,
          repositoryId,
          runId: queued.runId,
        }),
      })
    ),
    boundResponseSchema
  );
  if (!bound.bound) return errorResponse(404, "not_found", "Signing request was not found.");
  return dataResponse(
    { request: { ...created.request, runId: queued.runId, state: "queued" } },
    created.created ? 202 : 200
  );
}

async function retrySigningRequest(
  request: Request,
  env: SigningEnv,
  user: TrustedUser,
  id: string,
  hooks: SigningExecutionHooks
): Promise<Response> {
  const repositoryId = new URL(request.url).searchParams.get("repositoryId") ?? "";
  const repository = await ownedRunnerRepository(env, user.id, repositoryId);
  if (!repository || !runnerAccess(user, repository.id, true))
    return errorResponse(404, "not_found", "Signing request was not found.");
  const { runId } = SigningRetryInputSchema.parse(await readJsonLimited(request, 4096));
  const stub = coordinator(env, user.id);
  const snapshot = await stub.retrySnapshot(id, user.id, repository.id);
  if (!snapshot) return errorResponse(404, "not_found", "Signing request was not found.");
  const details = {
    request: snapshot.request,
    dispatch: SigningReconcileDispatchSchema.parse(JSON.parse(snapshot.dispatchJson)),
  };
  let failedGeneration = details.dispatch.generation;
  if (runId !== null) {
    const failed = await env.DB.prepare(
      `SELECT s.generation,j.status,j.conclusion FROM actions_signing_runs s
       JOIN actions_runner_runs j ON j.run_id=s.run_id
       WHERE s.run_id=? AND s.request_id=? AND s.owner_id=? AND s.repository_id=?`
    )
      .bind(runId, id, user.id, repository.id)
      .first<{ generation: number; status: string; conclusion: string | null }>();
    if (!failed) return errorResponse(404, "not_found", "Signing run was not found.");
    if (failed.status !== "completed" || failed.conclusion !== "failure")
      return errorResponse(
        409,
        "signing_retry_conflict",
        "Only a failed signing stage can be retried."
      );
    failedGeneration = failed.generation;
  } else if (details.request.runId !== null) {
    if (details.request.state !== "failed" && details.dispatch.generation > 1)
      return dataResponse(details.request);
    return errorResponse(
      409,
      "signing_retry_conflict",
      "The signing request changed before retry."
    );
  } else if (details.request.state !== "failed") {
    return errorResponse(
      409,
      "signing_retry_conflict",
      "Only a failed signing stage can be retried."
    );
  }
  if (details.request.expiresAt <= Date.now())
    return errorResponse(410, "signing_request_expired", "The signing request has expired.");
  if (details.dispatch.generation > failedGeneration && details.request.runId) {
    const existing = await env.DB.prepare("SELECT 1 FROM actions_runner_runs WHERE run_id=?")
      .bind(details.request.runId)
      .first();
    if (existing && details.request.state !== "failed") return dataResponse(details.request);
  }
  const profile = await hooks.loadApprovedProfile(user, repository.id, details.request.profile);
  if (!profile?.enabled || profile.revision !== details.request.profileRevision)
    return errorResponse(
      409,
      "signing_profile_changed",
      "The original signing profile is no longer approved."
    );
  if (
    !(await hooks.verifySourceCurrent(user.id, repository.id, profile, details.dispatch.submission))
  )
    return errorResponse(
      409,
      "signing_source_changed",
      "The approved source run is no longer valid."
    );
  const input = await env.SIGNING_ARTIFACTS.head(
    signingObjectKey(user.id, repository.id, id, previousStage(details.dispatch.stage) ?? "source")
  );
  if (!input || input.size !== details.dispatch.inputSize)
    return errorResponse(
      410,
      "signing_object_unavailable",
      "The validated signing input is no longer available."
    );
  if (
    ["finalize", "dmg_finalize"].includes(details.dispatch.stage) &&
    (await hooks.verifyNotarization(
      user.id,
      repository.id,
      profile,
      details.dispatch.previousVerification
    )) !== "Accepted"
  )
    return errorResponse(
      409,
      "signing_notarization_unavailable",
      "The notarization has not been accepted."
    );
  const result = await stub.retryStage(id, user.id, repository.id, runId, failedGeneration);
  if (result.status !== "ready" || !result.snapshot.request.runId)
    return errorResponse(
      409,
      "signing_retry_conflict",
      "The signing request changed before retry."
    );
  const reservedRunId = result.snapshot.request.runId;
  const prepared = {
    request: result.snapshot.request,
    dispatch: SigningReconcileDispatchSchema.parse(JSON.parse(result.snapshot.dispatchJson)),
  };
  const logger = createLogger(env.LOG_LEVEL, { service: "actions-signing", requestId: id });
  if (result.upload && result.upload.uploadId !== "pending") {
    try {
      await env.SIGNING_ARTIFACTS.resumeMultipartUpload(
        result.upload.key,
        result.upload.uploadId
      ).abort();
    } catch (error) {
      logger.warn("signing:retry-upload-abort-failed", {
        errorType: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  const dispatch = prepared.dispatch;
  await hooks.enqueue({
    runId: reservedRunId,
    requestId: id,
    ownerId: user.id,
    repositoryId: repository.id,
    workflowOid: dispatch.profile.workflowOid,
    workflowPath: dispatch.profile.workflowPath,
    workflowSource: dispatch.profile.workflowSource,
    stage: dispatch.stage,
    inputDigest: dispatch.inputDigest,
    platform: dispatch.profile.platform,
    generation: dispatch.generation,
    nonce: dispatch.nonce,
    timeoutMinutes: dispatch.profile.timeoutMinutes,
    sourceDigest: dispatch.submission.sourceDigest,
    profileRevision: dispatch.profile.revision,
  });
  logger.info("signing:stage-retried", { runId: prepared.request.runId, stage: dispatch.stage });
  return dataResponse(prepared.request, 202);
}

export async function handleSigningRoute(
  request: Request,
  env: SigningEnv,
  user: TrustedUser | null,
  executionHooks: SigningExecutionHooks
): Promise<Response> {
  const logger = createLogger(env.LOG_LEVEL, { service: "actions-signing-admission" });
  let phase:
    | "route"
    | "runner"
    | "submission"
    | "profile"
    | "source"
    | "coordinator"
    | "source_storage"
    | "enqueue"
    | "bind" = "route";
  const url = new URL(request.url);
  const path = url.pathname.split("/").filter(Boolean);
  if (path[0] !== "signing")
    return errorResponse(404, "not_found", "Signing endpoint was not found.");
  if (!user || user.agentSession)
    return errorResponse(403, "forbidden", "An account owner session is required.");
  try {
    if (path[1] === "source-credential" && path.length === 2) {
      const method = request.method;
      if (method !== "GET" && method !== "POST" && method !== "DELETE")
        return errorResponse(
          405,
          "method_not_allowed",
          "Signing source credential operation is not supported."
        );
      if (method !== "GET") {
        const authenticationError = recentHumanError(user);
        if (authenticationError) return authenticationError;
      }
      const repositoryId = url.searchParams.get("repositoryId") ?? "";
      const repository = repositoryId
        ? await ownedRunnerRepository(env, user.id, repositoryId)
        : null;
      if (!repository || !runnerAccess(user, repository.id, false))
        return errorResponse(404, "not_found", "Runner repository was not found.");
      if (method === "POST")
        await installSigningSourceCredential(
          env,
          user.id,
          repository.id,
          await readJsonLimited(request, 4096)
        );
      else if (method === "DELETE")
        await removeSigningSourceCredential(env, user.id, repository.id);
      return dataResponse(await signingSourceCredentialStatus(env, user.id, repository.id));
    }
    if (path[1] === "profiles") {
      const repositoryId = url.searchParams.get("repositoryId") ?? "";
      if (request.method === "POST" && path.length === 2) {
        const authenticationError = recentHumanError(user);
        if (authenticationError) return authenticationError;
      }
      const repository = repositoryId
        ? await ownedRunnerRepository(env, user.id, repositoryId)
        : null;
      if (!repository || !runnerAccess(user, repository.id, false))
        return errorResponse(404, "not_found", "Signing profile was not found.");
      if (request.method === "GET" && path.length === 2)
        return dataResponse({ profiles: await listApprovedProfiles(env, user.id, repository.id) });
      if (request.method === "POST" && path.length === 2) {
        const body = z
          .object({ name: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/) })
          .strict()
          .parse(await readJsonLimited(request, 4096));
        const profile = await saveApprovedProfile(env, user, repository.id, body.name);
        return dataResponse(signingProfileMetadata(profile, profile.approvedAt), 201);
      }
      return errorResponse(
        405,
        "method_not_allowed",
        "Signing profile operation is not supported."
      );
    }
    if ((path[1] === "ipa" || path[1] === "apk") && path.length === 2) {
      if (request.method !== "POST")
        return errorResponse(405, "method_not_allowed", "Signing operation is not supported.");
      const authenticationError = recentHumanError(user);
      if (authenticationError) return authenticationError;
      const repositoryId = url.searchParams.get("repositoryId") ?? "";
      const repository = repositoryId
        ? await ownedRunnerRepository(env, user.id, repositoryId)
        : null;
      if (!repository) return errorResponse(404, "not_found", "Runner repository was not found.");
      const body = await readJsonLimited(request, 4096);
      const input =
        path[1] === "apk"
          ? SigningApkUploadInputSchema.parse(body)
          : SigningIpaUploadInputSchema.parse(body);
      let profile: SigningProfile;
      if ("profile" in input) {
        const approved = await executionHooks.loadApprovedProfile(
          user,
          repository.id,
          input.profile
        );
        if (
          !approved?.enabled ||
          approved.platform !== "android" ||
          approved.revision !== input.revision
        )
          return errorResponse(
            409,
            "signing_profile_unavailable",
            "Select an approved Android profile."
          );
        if (input.sourceSize > approved.policy.project.max_artifact_bytes)
          return errorResponse(
            413,
            "signing_source_too_large",
            "The APK exceeds the approved profile limit."
          );
        if (!(await storedCredentialRow(env, user.id, repository.id, approved)))
          return errorResponse(
            409,
            "signing_credentials_unavailable",
            "Install the Android signing credential first."
          );
        profile = approved;
      } else {
        profile = await approveUploadProfile(env, user, repository.id, input.bundleId ?? null);
      }
      logger.info("signing:upload-accepted", { profile: profile.name, platform: profile.platform });
      return await acceptSigningSource(
        env,
        user,
        repository.id,
        profile,
        {
          profile: profile.name,
          platform: profile.platform,
          sourceRepositoryId: SIGNING_UPLOAD_SOURCE,
          // The file digest identifies uploads that have no source commit.
          sourceCommitOid: input.sourceDigest.slice(7, 47),
          sourceRunId: SIGNING_UPLOAD_SOURCE,
          sourceDigest: input.sourceDigest,
          sourceSize: input.sourceSize,
          version: "version" in input ? input.version : "0.0.0",
        },
        `${path[1]}-${crypto.randomUUID()}`,
        executionHooks
      );
    }
    if (
      path[1] === "trusted-sources" ||
      path[1] === "credentials" ||
      path[1] === "apple-team" ||
      path[1] === "applications"
    )
      return await handleApplicationRoute(request, env, user, url, path);
    if (path[1] !== "requests")
      return errorResponse(404, "not_found", "Signing endpoint was not found.");
    if (request.method === "GET" && path.length === 2 && url.searchParams.has("recent")) {
      if (user.job || user.token)
        return errorResponse(403, "forbidden", "An account owner session is required.");
      const requests = await coordinator(env, user.id).listRecent(user.id, RECENT_SIGNING_LIMIT);
      const now = Date.now();
      return dataResponse({
        requests: await Promise.all(
          requests.slice(0, RECENT_SIGNING_LIMIT).map(async ({ retained, ...entry }) => ({
            ...entry,
            share:
              retained && signingOutputAvailable(entry.request, now)
                ? await signingSharePath(env, entry.request)
                : null,
          }))
        ),
        truncated: requests.length > RECENT_SIGNING_LIMIT,
      });
    }
    if (request.method === "GET" && path.length === 2) {
      const repositoryId = url.searchParams.get("repositoryId") ?? user.job?.repositoryId ?? "";
      const sourceRunId = url.searchParams.get("sourceRunId") ?? "";
      if (!/^[1-9]\d*$/.test(sourceRunId))
        return errorResponse(400, "bad_request", "sourceRunId is required.");
      const repository = await ownedRunnerRepository(env, user.id, repositoryId);
      if (!repository || !runnerAccess(user, repository.id, false))
        return errorResponse(404, "not_found", "Signing requests were not found.");
      const requests = await coordinator(env, user.id).listSourceRun(
        user.id,
        repository.id,
        sourceRunId
      );
      return dataResponse({ requests: requests.slice(0, 100), truncated: requests.length > 100 });
    }
    if (request.method === "POST" && path.length === 2) {
      phase = "runner";
      const repositoryId = url.searchParams.get("repositoryId") ?? user.job?.repositoryId;
      if ((user.job || user.token) && !repositoryId)
        return errorResponse(400, "bad_request", "repositoryId is required.");
      const repository = await ownedRunnerRepository(env, user.id, repositoryId);
      if (!repository || !runnerAccess(user, repository.id, true)) {
        logger.warn("signing:admission-rejected", {
          phase,
          code: "signing_runner_unavailable",
        });
        return errorResponse(
          503,
          "signing_runner_unavailable",
          "The private account Runner is unavailable."
        );
      }
      phase = "submission";
      const idempotencyKey = request.headers.get("Idempotency-Key") ?? "";
      if (!/^[A-Za-z0-9_.-]{16,128}$/.test(idempotencyKey))
        return errorResponse(400, "bad_request", "A valid idempotency key is required.");
      const submission = SigningSubmissionSchema.parse(await readJsonLimited(request, 16_384));
      phase = "profile";
      const profile = await executionHooks.loadApprovedProfile(
        user,
        repository.id,
        submission.profile
      );
      if (!profile || !profile.enabled || profile.platform !== submission.platform) {
        logger.warn("signing:admission-rejected", {
          phase,
          code: "signing_profile_unavailable",
        });
        return errorResponse(
          503,
          "signing_profile_unavailable",
          "No approved signing profile is available."
        );
      }
      if (submission.sourceSize > profile.policy.project.max_artifact_bytes)
        return errorResponse(
          413,
          "signing_source_too_large",
          "The source artifact exceeds the approved profile limit."
        );
      phase = "source";
      const source = await executionHooks.verifySource(
        user,
        repository.id,
        profile,
        submission,
        request.headers.get("X-Run-Identity"),
        new URL(request.url).origin
      );
      if (!source.ok) {
        logger.warn("signing:admission-rejected", {
          phase,
          code: "signing_source_not_allowed",
          reason: source.reason,
          ...(source.detail ? { detail: source.detail } : {}),
          profile: submission.profile,
          platform: submission.platform,
        });
        return errorResponse(
          422,
          "signing_source_not_allowed",
          "The source run is not authorized by the approved profile."
        );
      }
      return await acceptSigningSource(
        env,
        user,
        repository.id,
        profile,
        submission,
        idempotencyKey,
        executionHooks
      );
    }
    if (path[2] && path[3] === "source") {
      const id = z.uuid().parse(path[2]);
      const repositoryId = url.searchParams.get("repositoryId") ?? user.job?.repositoryId ?? "";
      const repository = await ownedRunnerRepository(env, user.id, repositoryId);
      if (!repository || !runnerAccess(user, repository.id, true))
        return errorResponse(404, "not_found", "Signing request was not found.");
      if (request.method === "POST" && path.length === 5 && path[4] === "complete")
        return await queueSigningSource(env, user, repository.id, id, executionHooks);
      if (request.method === "PUT" && path.length === 6 && path[4] === "parts") {
        const plan = await coordinator(env, user.id).sourceUpload(id, user.id, repository.id);
        const part = Number(path[5]);
        const expected =
          part < plan.partCount
            ? plan.partSize
            : plan.request.sourceSize - (plan.partCount - 1) * plan.partSize;
        const start = (part - 1) * plan.partSize;
        if (
          !Number.isInteger(part) ||
          part < 1 ||
          part > plan.partCount ||
          plan.uploadId === "pending" ||
          plan.uploadId === "complete" ||
          !request.body ||
          request.headers.get("Content-Type") !== "application/octet-stream" ||
          request.headers.get("Content-Length") !== String(expected) ||
          request.headers.get("Content-Range") !==
            `bytes ${start}-${start + expected - 1}/${plan.request.sourceSize}` ||
          !/^sha256:[a-f0-9]{64}$/.test(request.headers.get("X-Part-Digest") ?? "")
        )
          return errorResponse(400, "bad_request", "Invalid source part.");
        const bytes = new Uint8Array(expected);
        const reader = request.body.getReader();
        let offset = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (offset + chunk.value.byteLength > expected) {
            await reader.cancel();
            return errorResponse(400, "bad_request", "Invalid source part length.");
          }
          bytes.set(chunk.value, offset);
          offset += chunk.value.byteLength;
        }
        if (offset !== expected)
          return errorResponse(400, "bad_request", "Invalid source part length.");
        const hash = await crypto.subtle.digest("SHA-256", bytes);
        const actual = `sha256:${Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("")}`;
        if (actual !== request.headers.get("X-Part-Digest"))
          return errorResponse(
            422,
            "signing_part_digest_mismatch",
            "Source part digest did not match."
          );
        const uploaded = await env.SIGNING_ARTIFACTS.resumeMultipartUpload(
          plan.key,
          plan.uploadId
        ).uploadPart(part, bytes);
        return dataResponse(
          await coordinator(env, user.id).recordSourcePart(
            id,
            user.id,
            repository.id,
            part,
            uploaded.etag,
            expected
          )
        );
      }
    }
    if (request.method === "GET" && path.length === 4 && path[3] === "diagnostics") {
      const repositoryId = url.searchParams.get("repositoryId") ?? "";
      const repository = await ownedRunnerRepository(env, user.id, repositoryId);
      if (!repository || !runnerAccess(user, repository.id, false))
        return errorResponse(404, "not_found", "Signing request was not found.");
      const snapshot = await coordinator(env, user.id).retrySnapshot(
        z.uuid().parse(path[2]),
        user.id,
        repository.id,
        true
      );
      if (!snapshot) return errorResponse(404, "not_found", "Signing request was not found.");
      const dispatch = SigningReconcileDispatchSchema.parse(JSON.parse(snapshot.dispatchJson));
      const sourceCurrent = await executionHooks.verifySourceCurrent(
        user.id,
        repository.id,
        dispatch.profile,
        dispatch.submission
      );
      const notarization = await notarizationDiagnostics(
        env,
        user.id,
        repository.id,
        dispatch.profile,
        dispatch.previousVerification
      );
      return dataResponse({ sourceCurrent, stage: dispatch.stage, notarization });
    }
    if (request.method === "POST" && path.length === 4 && path[3] === "retry")
      return await retrySigningRequest(request, env, user, z.uuid().parse(path[2]), executionHooks);
    if (request.method === "GET" && path.length === 3) {
      const repoParam = url.searchParams.get("repositoryId");
      if (!repoParam) return errorResponse(400, "bad_request", "repositoryId is required.");
      const repository = await ownedRunnerRepository(env, user.id, repoParam);
      if (!repository || !runnerAccess(user, repository.id, false))
        return errorResponse(404, "not_found", "Signing request was not found.");
      const response = await coordinator(env, user.id).fetch(
        new Request(`https://signing.internal/requests/${encodeURIComponent(path[2]!)}`, {
          headers: { "X-Signing-Owner": user.id, "X-Signing-Repository": repository.id },
        })
      );
      const value = z
        .object({ request: SigningRequestSchema.optional() })
        .parse(await readJsonLimited(response, 16_384));
      return response.ok && value.request
        ? dataResponse(value.request)
        : errorResponse(404, "not_found", "Signing request was not found.");
    }
    if (request.method === "DELETE" && path.length === 4 && path[3] === "output") {
      const repositoryId = url.searchParams.get("repositoryId") ?? user.job?.repositoryId ?? "";
      const repository = await ownedRunnerRepository(env, user.id, repositoryId);
      if (!repository || !runnerAccess(user, repository.id, true))
        return errorResponse(404, "not_found", "Signing request was not found.");
      const state = await coordinator(env, user.id).get(
        z.uuid().parse(path[2]),
        user.id,
        repository.id
      );
      if (!state || state.state !== "succeeded")
        return errorResponse(404, "not_found", "Signing output was not found.");
      await coordinator(env, user.id).releaseResult(state.id, user.id, repository.id);
      return dataResponse({ deleted: true });
    }
    if (
      request.method === "GET" &&
      path.length === 4 &&
      (path[3] === "download" || path[3] === "ios-distribution")
    ) {
      if (path[3] === "ios-distribution") {
        const denied = humanSessionError(user);
        if (denied) return denied;
      }
      const repoParam = url.searchParams.get("repositoryId");
      if (!repoParam) return errorResponse(400, "bad_request", "repositoryId is required.");
      const repository = await ownedRunnerRepository(env, user.id, repoParam);
      if (!repository || !runnerAccess(user, repository.id, false))
        return errorResponse(404, "not_found", "Signing request was not found.");
      const state = await signingRequestState(env, user.id, repository.id, z.uuid().parse(path[2]));
      if (!state || state.state !== "succeeded" || !state.outputDigest || !state.outputSize)
        return errorResponse(404, "not_found", "Signing output was not found.");
      if (!signingOutputAvailable(state)) {
        await coordinator(env, user.id).releaseResult(state.id, user.id, repository.id);
        return errorResponse(410, "gone", "Signing output is no longer available.");
      }
      if (path[3] === "ios-distribution")
        return state.stage === "ios_sign" && state.platform === "ios"
          ? signingIosDistributionResponse(env, state)
          : errorResponse(404, "not_found", "Signing output was not found.");
      return signingArtifactResponse(
        env,
        state,
        url.searchParams.get("format") === "file" ? "file" : "archive"
      );
    }
    return errorResponse(405, "method_not_allowed", "Signing operation is not supported.");
  } catch (error) {
    if (error instanceof ApplicationError)
      return errorResponse(error.status, error.code, error.detail);
    const message = error instanceof Error ? error.message : "";
    if (
      [
        "signing_retry_conflict",
        "signing_request_expired",
        "signing_stage_output_unavailable",
      ].includes(message)
    )
      return errorResponse(
        409,
        message,
        "The failed signing stage is no longer available for retry."
      );
    if (message === "github_token_invalid")
      return errorResponse(400, "github_token_invalid", "The GitHub token was rejected.");
    if (message === "signing_idempotency_conflict")
      return errorResponse(
        409,
        "conflict",
        "The idempotency key is already bound to another request."
      );
    if (message === "signing_profile_not_approved") {
      logger.warn("signing:admission-rejected", {
        phase,
        code: "signing_profile_not_approved",
      });
      return errorResponse(
        503,
        "signing_profile_unavailable",
        "No approved signing profile is available."
      );
    }
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      return errorResponse(400, "bad_request", "Invalid signing request.");
    const errorCode = new Set([
      "signing_runner_unavailable",
      "signing_profile_unavailable",
      "signing_profile_file_unavailable",
      "signing_profile_file_invalid",
      "signing_workflow_not_found",
      "signing_workflow_invalid",
      "invalid_signing_queue_input",
      "invalid_signing_workflow_requirements",
      "signing_initial_stage_not_admitted",
      "signing_source_run_metadata_failed",
      "signing_source_repository_metadata_failed",
    ]).has(message)
      ? message
      : "unclassified";
    const errorType =
      error instanceof TypeError
        ? "TypeError"
        : error instanceof RangeError
          ? "RangeError"
          : error instanceof Error
            ? "Error"
            : "unknown";
    logger.error("signing:admission-failed", {
      phase,
      code: errorCode,
      errorType,
    });
    return errorResponse(503, "signing_unavailable", "Signing service is unavailable.");
  }
}

async function handleApplicationRoute(
  request: Request,
  env: SigningEnv,
  user: TrustedUser,
  url: URL,
  path: string[]
): Promise<Response> {
  const method = request.method;
  const read = method === "GET";
  const applying = path[1] === "applications" && path.length === 2 && method === "POST";
  if (!read && !applying) {
    const authenticationError =
      path[1] === "applications" && path[3] === "reject"
        ? humanSessionError(user)
        : recentHumanError(user);
    if (authenticationError) return authenticationError;
  }
  const repositoryId =
    url.searchParams.get("repositoryId") ?? (applying ? user.job?.repositoryId : undefined) ?? "";
  const repository = repositoryId ? await ownedRunnerRepository(env, user.id, repositoryId) : null;
  if (!repository || !runnerAccess(user, repository.id, applying))
    return errorResponse(404, "not_found", "Runner repository was not found.");
  const unsupported = () =>
    errorResponse(405, "method_not_allowed", "Signing operation is not supported.");

  if (path[1] === "trusted-sources" && path.length === 2) {
    if (read) return dataResponse(await trustedSources(env, user.id, repository.id));
    if (method === "POST") {
      const body = SigningTrustedSourceAddSchema.parse(await readJsonLimited(request, 4096));
      return dataResponse(await addTrustedSource(env, user.id, repository.id, body.fullName));
    }
    if (method === "DELETE") {
      const body = SigningTrustedSourceRemoveSchema.parse(await readJsonLimited(request, 4096));
      return dataResponse(
        await removeTrustedSource(env, user.id, repository.id, body.githubRepositoryId)
      );
    }
    return unsupported();
  }

  if (path[1] === "credentials" && path.length === 2) {
    if (method === "POST" || method === "DELETE") {
      const credentials =
        method === "POST" ? z.record(z.string(), z.unknown()) : z.never().optional();
      const body = z
        .union([
          z.strictObject({ kind: SigningCredentialKindSchema, credentials }),
          z.strictObject({
            kind: z.literal("android"),
            profile: SigningProfileSchema.shape.name,
            revision: SigningProfileSchema.shape.revision,
            credentials,
          }),
        ])
        .parse(await readJsonLimited(request, method === "POST" ? 1_048_576 : 4096));
      if ("profile" in body) {
        const profile = await readProfile(env, user.id, repository.id, body.profile);
        if (
          !profile ||
          profile.revision !== body.revision ||
          profile.policy.project.android?.credential_scope !== "profile"
        )
          return errorResponse(
            409,
            "signing_profile_unavailable",
            "The approved Android profile changed."
          );
        if (method === "DELETE") {
          await removeAndroidProfileCredential(env, user.id, repository.id, profile.revision);
        } else if (
          !(await setAndroidProfileCredential(
            env,
            user.id,
            repository.id,
            profile,
            body.credentials
          ))
        ) {
          return errorResponse(
            400,
            "signing_credentials_invalid",
            "The Android keystore must match the approved certificate."
          );
        }
      } else if (method === "POST") {
        await installSigningCredential(env, user.id, repository.id, body.kind, body.credentials);
      } else {
        await removeSigningCredential(env, user.id, repository.id, body.kind);
      }
    } else if (!read) return unsupported();
    return dataResponse(await signingCredentialsStatus(env, user.id, repository.id));
  }

  if (path[1] === "apple-team") {
    if (path.length === 4 && path[2] === "testflight" && path[3] === "testers") {
      const denied = humanSessionError(user);
      if (denied) return denied;
      if (!read && method !== "POST") return unsupported();
      const profile = SigningProfileSchema.shape.name.parse(url.searchParams.get("profile"));
      const action = read
        ? null
        : SigningTesterActionSchema.parse(await readJsonLimited(request, 1024));
      const app = await openTestFlight(env, user.id, repository.id, profile);
      return dataResponse(
        action
          ? await changeTesters(env, app, action)
          : await signingTesters(env, app, url.searchParams.get("groupId"))
      );
    }
    if (path.length === 3 && path[2] === "testflight") {
      const denied = humanSessionError(user);
      if (denied) return denied;
      if (!read && method !== "POST") return unsupported();
      const profile = SigningProfileSchema.shape.name.parse(url.searchParams.get("profile"));
      const selection = read
        ? undefined
        : SigningTestFlightInputSchema.parse(await readJsonLimited(request, 1024));
      const reviewBuildId = read
        ? SigningTestFlightInputSchema.shape.buildId
            .nullable()
            .parse(url.searchParams.get("reviewBuildId"))
        : null;
      return dataResponse(
        await signingTestFlight(env, user.id, repository.id, profile, selection, reviewBuildId)
      );
    }
    if (path.length === 2) {
      if (read) return dataResponse(await appleTeamStatus(env, user.id, repository.id));
      if (method !== "POST") return unsupported();
      const settings = SigningAppleTeamSettingsSchema.parse(await readJsonLimited(request, 8192));
      return dataResponse(await saveAppleTeamSettings(env, user, repository.id, settings));
    }
    if (path.length === 3 && path[2] === "profiles") {
      if (method === "POST") {
        const body = appleProfilesUploadSchema.parse(await readJsonLimited(request, 3_500_000));
        return dataResponse(await uploadAppleProfiles(env, user.id, repository.id, body.profiles));
      }
      if (method === "DELETE") {
        const body = appleProfileRemoveSchema.parse(await readJsonLimited(request, 4096));
        return dataResponse(await removeAppleProfile(env, user.id, repository.id, body.bundleId));
      }
      return unsupported();
    }
    return errorResponse(404, "not_found", "Signing endpoint was not found.");
  }

  if (path.length === 2) {
    if (read)
      return dataResponse({ applications: await listApplications(env, user.id, repository.id) });
    if (!applying) return unsupported();
    const application = SigningApplicationSchema.parse(await readJsonLimited(request, 16_384));
    const { entry, created } = await applySigningApplication(env, {
      ownerId: user.id,
      repositoryId: repository.id,
      application,
      runIdentity: request.headers.get("X-Run-Identity"),
      audience: url.origin,
    });
    return dataResponse({ application: entry }, created ? 202 : 200);
  }
  if (path.length === 4 && method === "POST") {
    const id = z.uuid().parse(path[2]);
    if (path[3] === "approve")
      return dataResponse({ application: await approveApplication(env, user, repository.id, id) });
    if (path[3] === "reject")
      return dataResponse({
        application: await rejectApplication(env, user.id, repository.id, id),
      });
    if (path[3] === "provision")
      return dataResponse({
        application: await provisionApplication(env, user.id, repository.id, id),
      });
  }
  return unsupported();
}

async function machineRpc<T>(
  env: SigningEnv,
  ownerId: string,
  id: string,
  operation: string,
  context: unknown,
  schema: z.ZodType<T>,
  payload?: unknown
): Promise<T> {
  const response = await coordinator(env, ownerId).fetch(
    new Request(`https://signing.internal/machine/${encodeURIComponent(id)}/${operation}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context, payload }),
    })
  );
  const envelope = z
    .object({ data: z.unknown().optional(), error: z.string().optional() })
    .parse(await readJsonLimited(response, 131_072));
  if (!response.ok || envelope.data === undefined)
    throw new Error(envelope.error ?? "signing_state_unavailable");
  return schema.parse(envelope.data);
}

const profileRpcSchema = z.object({
  profile: SigningProfileSchema,
  submission: SigningSubmissionSchema,
});
const profileContextRpcSchema = profileRpcSchema.extend({
  sourceDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  sourceCommitOid: z.string().regex(/^[a-f0-9]{40}$/),
  version: z.string(),
});
const objectTargetSchema = z.object({
  key: z.string().min(1),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  size: z.number().int().positive(),
});
const outputUploadBindingSchema = z.object({ key: z.string(), uploadId: z.string() });

const outputPartTargetSchema = z.object({
  key: z.string().min(1),
  uploadId: z.string().min(1),
  expected: z.number().int().positive(),
  total: z.number().int().positive(),
});

async function authorizeMachine(raw: unknown, id: string, env: SigningEnv) {
  const parsed = SigningMachineContextSchema.safeParse(raw);
  if (!parsed.success || parsed.data.requestId !== id || parsed.data.leaseExpiresAt <= Date.now())
    return null;
  try {
    await machineRpc(env, parsed.data.ownerId, id, "profile", parsed.data, profileRpcSchema);
  } catch {
    return null;
  }
  const current = await env.DB.prepare(
    `SELECT 1 AS active FROM actions_signing_profiles
     WHERE owner_id=? AND repository_id=? AND revision=? AND approved_by=?
       AND revoked_at IS NULL AND json_extract(profile_json,'$.workflowOid')=?
       AND json_extract(profile_json,'$.platform')=?`
  )
    .bind(
      parsed.data.ownerId,
      parsed.data.repositoryId,
      parsed.data.profileRevision,
      parsed.data.ownerId,
      parsed.data.workflowOid,
      parsed.data.platform
    )
    .first<{ active: number }>();
  if (!current) return null;
  return parsed.data;
}

function objectHeaders(digest: string, size: number, start = 0): Headers {
  const headers = new Headers({
    "Content-Type": "application/zip",
    "Content-Length": String(size - start),
    "Accept-Ranges": "bytes",
    "X-Signing-Digest": digest,
    "Cache-Control": "no-store",
  });
  if (start) headers.set("Content-Range", `bytes ${start}-${size - 1}/${size}`);
  return headers;
}

function parseRange(header: string | null, size: number): number {
  if (!header) return 0;
  const match = /^bytes=(\d{1,15})-$/.exec(header);
  if (!match || Number(match[1]) >= size) throw new Error("invalid_range");
  return Number(match[1]);
}

export async function handleSigningMachineRoute(
  request: Request,
  env: SigningEnv,
  trustedContext: unknown,
  hooks: SigningExecutionHooks
): Promise<Response> {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  if (
    parts[0] !== "runner" ||
    parts[1] !== "signing" ||
    parts[2] !== "requests" ||
    !parts[3] ||
    !parts[4]
  )
    return errorResponse(404, "not_found", "Signing runner endpoint was not found.");
  const id = parts[3];
  const operation = parts[4];
  const logger = createLogger(env.LOG_LEVEL, {
    service: "actions-signing",
    requestId: id,
  });
  const context = await authorizeMachine(trustedContext, id, env);
  if (!context) return errorResponse(403, "forbidden", "The active signing job lease is required.");
  try {
    if (operation === "start" && request.method === "POST") {
      return dataResponse(
        await machineRpc(
          env,
          context.ownerId,
          id,
          "start",
          context,
          z.object({ state: z.literal("running"), manifest: manifestSchema }).strict()
        )
      );
    }
    if (operation === "heartbeat" && request.method === "POST") {
      return dataResponse(
        await machineRpc(
          env,
          context.ownerId,
          id,
          "heartbeat",
          context,
          z.object({ leaseExpiresAt: z.number().int().positive() })
        )
      );
    }
    if (operation === "download" && request.method === "GET") {
      const objectName = new URL(request.url).searchParams.get("object") ?? "input";
      if (objectName !== "input" && objectName !== "template")
        return errorResponse(400, "bad_request", "Requested signing input object is invalid.");
      const target = await machineRpc(
        env,
        context.ownerId,
        id,
        "download",
        context,
        objectTargetSchema,
        { object: objectName }
      );
      const start = parseRange(request.headers.get("Range"), target.size);
      const object = await env.SIGNING_ARTIFACTS.get(
        target.key,
        start ? { range: { offset: start } } : undefined
      );
      if (!object || object.size !== target.size)
        return errorResponse(
          409,
          "signing_object_unavailable",
          "The validated source archive is unavailable."
        );
      return new Response(object.body, {
        status: start ? 206 : 200,
        headers: objectHeaders(target.digest, target.size, start),
      });
    }
    if (REMOTE_OPERATIONS.has(operation)) {
      const { profile } = await machineRpc(
        env,
        context.ownerId,
        id,
        "remote-authorized",
        context,
        profileRpcSchema
      );
      return handleRemoteOperation(request, env, context, profile, operation, parts[5]);
    }
    if (operation === "apple-remote") {
      const { profile } = await machineRpc(
        env,
        context.ownerId,
        id,
        "remote-authorized",
        context,
        profileRpcSchema
      );
      return handleAppleRemote(request, env, context, profile, parts[5]);
    }
    if (operation === "authorize-sign" && request.method === "POST") {
      const { profile, submission } = await machineRpc(
        env,
        context.ownerId,
        id,
        "profile",
        context,
        profileRpcSchema
      );
      let ios: IosGrantBundles | undefined;
      if (profile.platform === "ios") {
        const input = iosAuthorizeInputSchema.safeParse(await readJsonLimited(request, 16_384));
        const recipeBundle = profile.policy.project.ios?.bundle_id ?? "";
        const derived = profile.policy.upload === "derived";
        const appBundle = input.success
          ? derived
            ? input.data.app_bundle
            : !input.data.app_bundle && recipeBundle
          : undefined;
        if (
          !input.success ||
          !appBundle ||
          (derived && !appBundle.startsWith(`${recipeBundle}.`)) ||
          !input.data.bundles.every((bundle) => bundle.startsWith(`${appBundle}.`))
        )
          return errorResponse(
            422,
            "signing_bundles_invalid",
            "Bundle identifiers must extend the profile's bundle identifier."
          );
        ios = { appBundle, bundles: input.data.bundles };
      }
      if (
        !(await hooks.verifySourceCurrent(
          context.ownerId,
          context.repositoryId,
          profile,
          submission
        ))
      )
        return errorResponse(
          409,
          "signing_source_changed",
          "The approved source run or release tag is no longer valid."
        );
      await machineRpc(
        env,
        context.ownerId,
        id,
        "authorize-sign",
        context,
        z.object({ authorized: z.literal(true) })
      );
      const grant = await hooks.authorizeCredentials(context, profile, ios);
      if (
        !grant ||
        grant.expiresAt <= Date.now() ||
        grant.expiresAt > context.leaseExpiresAt ||
        grant.expiresAt > Date.now() + 10 * 60_000
      )
        return errorResponse(
          503,
          "signing_credentials_unavailable",
          "A request-scoped signing credential grant is unavailable."
        );
      return dataResponse({
        credentials: grant.credentials,
        expiresAt: grant.expiresAt,
        leaseExpiresAt: context.leaseExpiresAt,
      });
    }
    if (operation === "output" && parts.length === 5 && request.method === "POST") {
      if (request.headers.get("Content-Type") !== "application/json")
        return errorResponse(400, "bad_request", "Output metadata must be JSON.");
      const body = z
        .object({
          digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
          size: z.number().int().positive().max(2_000_000_000),
        })
        .strict()
        .parse(await readJsonLimited(request, 4096));
      const { digest, size } = body;
      const transfer = await machineRpc(
        env,
        context.ownerId,
        id,
        "output-begin",
        context,
        z.object({
          key: z.string(),
          uploadId: z.string(),
          partSize: z.number().int().positive(),
          partCount: z.number().int().positive(),
          receivedParts: z.array(z.number().int().positive()),
          verified: z.boolean(),
        }),
        { digest, size }
      );
      if (transfer.uploadId === "pending" && !transfer.verified) {
        const upload = await env.SIGNING_ARTIFACTS.createMultipartUpload(transfer.key, {
          customMetadata: {
            ownerId: context.ownerId,
            repositoryId: context.repositoryId,
            requestId: id,
            sha256: digest,
            size: String(size),
          },
        });
        let bound: z.infer<typeof outputUploadBindingSchema>;
        try {
          bound = await machineRpc(
            env,
            context.ownerId,
            id,
            "output-bind",
            context,
            outputUploadBindingSchema,
            { uploadId: upload.uploadId }
          );
        } catch (error) {
          await upload.abort();
          throw error;
        }
        if (bound.uploadId !== upload.uploadId) await upload.abort();
        return dataResponse({ ...transfer, key: bound.key, uploadId: bound.uploadId });
      }
      return dataResponse(transfer);
    }
    if (operation === "output" && parts[5] === "parts" && parts[6] && request.method === "PUT") {
      if (request.headers.get("Content-Type") !== "application/octet-stream")
        return errorResponse(400, "bad_request", "Output must be an octet stream.");
      const sizeHeader = request.headers.get("Content-Length") ?? "";
      if (!/^\d{1,10}$/.test(sizeHeader) || !request.body)
        return errorResponse(411, "length_required", "Output content length is required.");
      const size = Number(sizeHeader);
      const part = Number(parts[6]);
      const target = await machineRpc(
        env,
        context.ownerId,
        id,
        "output-part",
        context,
        outputPartTargetSchema,
        { part, length: size }
      );
      const start = (part - 1) * 8 * 1024 * 1024;
      const end = start + target.expected - 1;
      if (
        request.headers.get("Content-Range") !== `bytes ${start}-${end}/${target.total}` ||
        !/^sha256:[a-f0-9]{64}$/.test(request.headers.get("X-Part-Digest") ?? "")
      )
        return errorResponse(400, "bad_request", "Output part range and digest are required.");
      const { readable, writable } = new FixedLengthStream(target.expected);
      let received = 0;
      const hasher = new crypto.DigestStream("SHA-256");
      const [toUpload, toHash] = request.body.tee();
      const hashDone = toHash.pipeTo(hasher);
      const counted = toUpload.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            received += chunk.byteLength;
            controller.enqueue(chunk);
          },
        })
      );
      const piping = counted.pipeTo(writable).then(
        () => true,
        () => false
      );
      let uploaded: R2UploadedPart;
      try {
        uploaded = await env.SIGNING_ARTIFACTS.resumeMultipartUpload(
          target.key,
          target.uploadId
        ).uploadPart(part, readable);
      } catch {
        const intact = await Promise.race([
          piping,
          new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 100)),
        ]);
        return errorResponse(
          intact && received === target.expected ? 503 : 400,
          "signing_part_upload_failed",
          "Output part upload failed."
        );
      }
      if (!(await piping))
        return errorResponse(400, "bad_request", "Output part length is invalid.");
      await hashDone;
      const partDigest = `sha256:${Array.from(new Uint8Array(await hasher.digest), (value) => value.toString(16).padStart(2, "0")).join("")}`;
      if (partDigest !== request.headers.get("X-Part-Digest"))
        return errorResponse(
          422,
          "signing_part_digest_mismatch",
          "Output part digest did not match."
        );
      return dataResponse(
        await machineRpc(
          env,
          context.ownerId,
          id,
          "output-record",
          context,
          z.object({
            part: z.number().int().positive(),
            receivedParts: z.array(z.number().int().positive()),
          }),
          { part, etag: uploaded.etag, size }
        )
      );
    }
    if (operation === "output" && parts[5] === "complete" && request.method === "POST") {
      const plan = await machineRpc(
        env,
        context.ownerId,
        id,
        "output-complete",
        context,
        z.object({
          key: z.string(),
          uploadId: z.string(),
          digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
          size: z.number().int().positive(),
          verified: z.boolean(),
          parts: z.array(z.object({ partNumber: z.number().int().positive(), etag: z.string() })),
        })
      );
      if (plan.verified)
        return dataResponse({ digest: plan.digest, size: plan.size, verified: true });
      let object = plan.verified ? await env.SIGNING_ARTIFACTS.get(plan.key) : null;
      if (!object) {
        try {
          await env.SIGNING_ARTIFACTS.resumeMultipartUpload(plan.key, plan.uploadId).complete(
            plan.parts
          );
        } catch {
          object = await env.SIGNING_ARTIFACTS.get(plan.key);
          if (!object) throw new Error("signing_output_completion_unavailable");
        }
        object ??= await env.SIGNING_ARTIFACTS.get(plan.key);
      }
      if (!object || object.size !== plan.size) {
        await object?.body.cancel();
        if (object) await env.SIGNING_ARTIFACTS.delete(plan.key);
        return errorResponse(
          422,
          "signing_output_invalid",
          "The output archive is missing or has an invalid size."
        );
      }
      const digestStream = new crypto.DigestStream("SHA-256");
      await object.body.pipeTo(digestStream);
      const actual = `sha256:${Array.from(new Uint8Array(await digestStream.digest), (value) => value.toString(16).padStart(2, "0")).join("")}`;
      if (actual !== plan.digest) {
        await env.SIGNING_ARTIFACTS.delete(plan.key);
        return errorResponse(
          422,
          "signing_output_invalid",
          "The output archive digest did not match."
        );
      }
      return dataResponse(
        await machineRpc(
          env,
          context.ownerId,
          id,
          "output-verified",
          context,
          z.object({
            digest: z.string(),
            size: z.number().int().positive(),
            verified: z.literal(true),
          }),
          { digest: actual, size: plan.size }
        )
      );
    }
    if (operation === "complete" && request.method === "POST") {
      const body = z
        .object({
          digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
          size: z.number().int().positive().max(2_000_000_000),
          verificationReport: z.unknown(),
        })
        .strict()
        .parse(await readJsonLimited(request, 131_072));
      const output = await machineRpc(
        env,
        context.ownerId,
        id,
        "output-target",
        context,
        objectTargetSchema
      );
      if (body.digest !== output.digest || body.size !== output.size)
        return errorResponse(
          422,
          "signing_output_invalid",
          "The output archive is missing or does not match its declared digest."
        );
      const { profile, submission, sourceDigest, sourceCommitOid, version } = await machineRpc(
        env,
        context.ownerId,
        id,
        "profile",
        context,
        profileContextRpcSchema
      );
      if (
        !(await hooks.verifyOutput({
          context,
          profile,
          platform: profile.platform,
          sourceDigest,
          sourceCommitOid,
          version,
          outputDigest: output.digest,
          outputSize: output.size,
          report: body.verificationReport,
        }))
      )
        return errorResponse(
          422,
          "signing_verification_failed",
          "The platform verification report was rejected."
        );
      const completed = await machineRpc(
        env,
        context.ownerId,
        id,
        "complete",
        context,
        z.object({ state: SigningRequestSchema.shape.state }),
        { digest: body.digest, size: body.size, verificationReport: body.verificationReport }
      );
      if (completed.state === "succeeded")
        await coordinator(env, context.ownerId).releaseSource(id);
      if (
        completed.state === "succeeded" &&
        (await recordPublishDispatch(env, profile, submission, context.ownerId, id))
      )
        waitUntil(
          attemptPublishDispatch(env, id).catch((cause: unknown) => {
            logger.error("signing-publish:attempt-failed", {
              reason: cause instanceof Error ? cause.message : "unknown",
            });
          })
        );
      return dataResponse(completed, 202);
    }
    if (operation === "fail" && request.method === "POST") {
      const body = z
        .object({
          code: z
            .string()
            .regex(/^[a-z][a-z0-9_]{0,63}$/)
            .optional(),
          reason: z
            .string()
            .regex(/^[a-z0-9_]{1,64}$/)
            .optional(),
          detail: z.string().max(300).optional(),
        })
        .strict()
        .parse(await readJsonLimited(request, 4096));
      const result = await machineRpc(
        env,
        context.ownerId,
        id,
        "fail",
        context,
        z.object({ state: z.literal("failed") }),
        body
      );
      return dataResponse(result);
    }
    return errorResponse(405, "method_not_allowed", "Signing operation is not supported.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const errorCode = /^[a-z][a-z0-9_]{0,63}$/.test(message) ? message : "unclassified";
    logger.warn("signing:machine-operation-failed", {
      operation,
      errorCode,
      errorType: error instanceof Error ? error.name : "unknown",
    });
    if (error instanceof IosProvisionError)
      return errorResponse(
        errorCode === "apple_connect_unavailable" ? 503 : 422,
        errorCode,
        "iOS provisioning failed."
      );
    if (message === "invalid_range")
      return errorResponse(416, "range_not_satisfiable", "Requested source range is invalid.");
    if (message === "signing_operation_cap_exceeded")
      return errorResponse(429, "rate_limited", "The signing operation limit was reached.");
    if (message === "signing_lease_invalid")
      return errorResponse(409, "conflict", "The signing lease is no longer valid.");
    if (message === "signing_output_invalid")
      return errorResponse(409, "conflict", "Signing output does not match the active request.");
    return errorResponse(503, "signing_unavailable", "Signing operation failed closed.");
  }
}

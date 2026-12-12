import type { SigningPlatform } from "../../../packages/contracts/src/signing";
import {
  RunnerBudgetSchema,
  RunnerCapacitySchema,
  RUNNER_CLAIM_CANDIDATE_LIMIT,
  RUNNER_LEASE_MS,
  GITHUB_RUNNER_LEASE_MS,
  RUNNER_FAILURE_HOLD_BASE_MS,
  RUNNER_FAILURE_HOLD_MAX_MS,
  RUNNER_FAILURE_HOLD_THRESHOLD,
  RUNNER_SAMPLE_RETENTION_MS,
  RUNNER_SAMPLE_CLEANUP_LIMIT,
  type JobClaim,
  type RunnerBudget,
  type RunnerCapacity,
  type RunnerJobKind,
  type RunnerType,
} from "../../../packages/contracts/src/runners";
import {
  RESOURCE_LABEL_PREFIXES,
  ALLOW_LIMITED_CONNECT_LABEL,
  LIMITED_CONNECT_LABEL,
  eligibilityReasons,
  hasNeedLabels,
  matchesLabels,
  parseJobClaim,
  runnerNetworkReasons,
} from "../../../packages/contracts/runner-scheduling.mjs";
import type { RunnerEnv, RunnerRow } from "./runners";

export interface RunnerCandidate {
  kind: RunnerJobKind;
  execution_kind: "workflow" | "signing";
  id: string;
  repository_id: string;
  created_at: number;
  labels_json: string;
  default_minutes: number;
  request_id: string | null;
  stage: string | null;
  input_digest: string | null;
  workflow_oid: string | null;
  profile_revision: string | null;
  generation: number | null;
  nonce: string | null;
  platform: SigningPlatform | null;
  network_retry_key?: string | null;
  retry_source_runner_id?: string | null;
}

export interface EvaluatedRunnerCandidate {
  candidate: RunnerCandidate;
  labels: string[];
  claim: JobClaim;
  reasons: string[];
}

function parseLabels(json: string): string[] | null {
  try {
    const labels: unknown = JSON.parse(json);
    return Array.isArray(labels) && labels.every((label) => typeof label === "string")
      ? labels
      : null;
  } catch {
    return null;
  }
}

export function runnerHasPreferredCache(runner: RunnerRow, capacity: RunnerCapacity): boolean {
  return (
    capacity.cache?.supported === true &&
    (parseLabels(runner.labels_json) ?? []).some(
      (label) => label.toLowerCase() === "cache-available"
    )
  );
}

function parsedCapacity(json: string | null): RunnerCapacity | null {
  if (json === null) return null;
  try {
    const parsed = RunnerCapacitySchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function readRunnerCapacity(json: string | null): RunnerCapacity | null {
  return parsedCapacity(json);
}

function parsedBudget(json: string | null): RunnerBudget | null {
  if (json === null) return null;
  try {
    const parsed = RunnerBudgetSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function readRunnerBudget(json: string | null): RunnerBudget | null {
  return parsedBudget(json);
}

const usageExpression = (
  now: number | string,
  cutoff: number | string,
  githubJobs: "recent_github" | "actions_github_runner_jobs"
) => `
  COALESCE((SELECT SUM(MAX(0, MIN(COALESCE(j.completed_at, ${now}), ${now}) - MAX(j.started_at, ${cutoff})))
    FROM actions_runner_runs j WHERE j.runner_id=r.id AND j.started_at IS NOT NULL
      AND j.status IN ('running','completed') AND COALESCE(j.completed_at, ${now})>${cutoff}), 0) / 60000.0
  + COALESCE((SELECT SUM(MAX(0, MIN(COALESCE(j.completed_at, ${now}), ${now}) - MAX(j.started_at, ${cutoff})))
    FROM ${githubJobs} j WHERE j.runner_id=r.id AND j.started_at IS NOT NULL
      AND j.status IN ('running','completed') AND COALESCE(j.completed_at, ${now})>${cutoff}), 0) / 60000.0
  + COALESCE((SELECT SUM(MAX(0, MIN(json_extract(e.metadata_json,'$.completedAt'), ${now}) - MAX(json_extract(e.metadata_json,'$.startedAt'), ${cutoff})))
    FROM audit_events e WHERE e.subject_user_id=r.created_by AND e.created_at>${cutoff}
      AND e.action='actions.runner_demand_requeued' AND e.target_type='runner' AND e.target_id=r.id), 0) / 60000.0
  + COALESCE((SELECT SUM(MAX(0,MIN(n.completed_at,${now})-MAX(n.started_at,${cutoff})))
    FROM actions_runner_network_retries n WHERE n.kind='gitedge' AND n.source_runner_id=r.id
      AND n.completed_at>${cutoff}),0) / 60000.0`;

export interface RunnerUsage {
  id: string;
  exclusive: number;
  shared: number;
  minutes: number;
}

export async function readRunnerUsage(
  db: D1Database,
  ids: string[],
  now: number
): Promise<Map<string, RunnerUsage>> {
  if (!ids.length) return new Map();
  // Materialize the shared history once per pass instead of scanning all GitHub jobs for each runner.
  const rows = await db
    .prepare(
      `WITH recent_github AS MATERIALIZED (
      SELECT runner_id,status,started_at,completed_at FROM actions_github_runner_jobs
      WHERE runner_id IN (SELECT value FROM json_each(?1))
        AND (status='running' OR (status='completed' AND started_at IS NOT NULL
          AND (completed_at IS NULL OR completed_at>?3)))
    )
    SELECT r.id,
      (SELECT COUNT(*) FROM actions_runner_runs j WHERE j.runner_id=r.id AND j.status='running') AS exclusive,
      (SELECT COUNT(*) FROM recent_github j WHERE j.runner_id=r.id AND j.status='running') AS shared,
      ${usageExpression("?2", "?3", "recent_github")} AS minutes
    FROM actions_runners r WHERE r.id IN (SELECT value FROM json_each(?1))`
    )
    .bind(JSON.stringify(ids), now, now - RUNNER_SAMPLE_RETENTION_MS)
    .all<RunnerUsage>();
  return new Map(rows.results.map((row) => [row.id, row]));
}

export function runnerHasSlot(
  capacity: RunnerCapacity,
  usage: RunnerUsage,
  kind: RunnerJobKind
): boolean {
  const running = usage.exclusive + usage.shared;
  if (capacity.vmMemoryBlock || capacity.busy >= capacity.slots || running >= capacity.slots)
    return false;
  if (capacity.isolation === "vm") return true;
  return usage.exclusive === 0 && (kind === "github" || running === 0);
}

export async function runnerUsageMinutes24h(
  env: RunnerEnv,
  runnerId: string,
  now: number
): Promise<number> {
  return (await readRunnerUsage(env.DB, [runnerId], now)).get(runnerId)?.minutes ?? 0;
}

type CandidateTarget = { kind: RunnerJobKind; id: string } | null;

// One query serves the ranked queue and the re-read of an offered job so both apply identical filters.
async function queryRunnerCandidates(
  env: RunnerEnv,
  runner: RunnerRow,
  target: CandidateTarget,
  offset = 0
): Promise<RunnerCandidate[]> {
  const available = parseLabels(runner.labels_json) ?? [];
  const runnerLabels = JSON.stringify(available);
  const limited = runnerNetworkReasons([], available).length ? 1 : 0;
  const ordinaryLabel =
    RESOURCE_LABEL_PREFIXES.map((prefix) => `lower(required.value) NOT LIKE '${prefix}%'`).join(
      " AND "
    ) + ` AND lower(required.value)<>'${ALLOW_LIMITED_CONNECT_LABEL}'`;
  const gitedgeTarget = target === null ? null : target.kind === "gitedge" ? target.id : "";
  const githubTarget = target === null ? null : target.kind === "github" ? target.id : "";
  const rows = await env.DB.prepare(
    `SELECT * FROM (
      SELECT 'gitedge' AS kind,CASE WHEN s.run_id IS NULL THEN 'workflow' ELSE 'signing' END AS execution_kind,
        j.run_id AS id,p.id AS repository_id,a.created_at,j.labels_json,j.timeout_minutes AS default_minutes,
        s.request_id,s.stage,s.input_digest,s.workflow_oid,s.profile_revision,s.generation,s.nonce,s.platform,
        retry.retry_key AS network_retry_key,retry.source_runner_id AS retry_source_runner_id
      FROM actions_runner_runs j JOIN actions_runs a ON a.id=j.run_id
        JOIN repositories p ON p.id=a.repository_id JOIN users u ON u.id=a.created_by
        LEFT JOIN actions_signing_runs s ON s.run_id=j.run_id
        LEFT JOIN actions_runner_network_retries retry ON retry.retry_key='gitedge:'||j.run_id
      WHERE j.status='queued' AND (? IS NULL OR j.run_id=?) AND p.namespace_id=? AND (? IS NULL OR p.id=?)
        AND (?=0 OR EXISTS (SELECT 1 FROM json_each(j.labels_json) WHERE lower(value)='${ALLOW_LIMITED_CONNECT_LABEL}'))
        AND (retry.retry_key IS NULL OR (?=0 AND retry.source_runner_id IS NOT ?))
        AND p.deleted_at IS NULL AND p.archived=0 AND p.actions_enabled=1
        AND p.actions_runner_enabled=1 AND u.disabled_at IS NULL
        AND (s.run_id IS NULL OR (s.owner_id=? AND s.repository_id=p.id))
        AND NOT EXISTS (SELECT 1 FROM json_each(j.labels_json) required
          WHERE ${ordinaryLabel}
            AND lower(required.value) NOT IN (SELECT lower(value) FROM json_each(?)))
      UNION ALL
      SELECT 'github' AS kind,'workflow' AS execution_kind,j.id,p.id AS repository_id,j.created_at,
        j.labels_json,360 AS default_minutes,NULL AS request_id,NULL AS stage,
        NULL AS input_digest,NULL AS workflow_oid,NULL AS profile_revision,NULL AS generation,NULL AS nonce,NULL AS platform,
        retry.retry_key AS network_retry_key,retry.source_runner_id AS retry_source_runner_id
      FROM actions_github_runner_jobs j JOIN forge_github_connections c ON c.id=j.connection_id
        JOIN repositories p ON p.id=c.repository_id JOIN users u ON u.id=c.created_by
        LEFT JOIN actions_runner_network_retries retry ON retry.kind='github'
          AND retry.connection_id=j.connection_id AND retry.github_run_id=j.github_run_id
      WHERE j.status='queued' AND (? IS NULL OR j.id=?) AND c.enabled=1 AND c.runner_enabled=1
        AND p.namespace_id=? AND (? IS NULL OR p.id=?)
        AND (?=0 OR EXISTS (SELECT 1 FROM json_each(j.labels_json) WHERE lower(value)='${ALLOW_LIMITED_CONNECT_LABEL}'))
        AND (retry.retry_key IS NULL OR (?=0 AND retry.source_runner_id IS NOT ?))
        AND p.deleted_at IS NULL AND p.archived=0 AND p.actions_enabled=1 AND u.disabled_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM json_each(j.labels_json) required
          WHERE ${ordinaryLabel}
            AND lower(required.value) NOT IN (SELECT lower(value) FROM json_each(?)))
    ) ORDER BY created_at,id,kind LIMIT ? OFFSET ?`
  )
    .bind(
      gitedgeTarget,
      gitedgeTarget,
      runner.namespace_id,
      runner.repository_id,
      runner.repository_id,
      limited,
      limited,
      runner.id,
      runner.created_by,
      runnerLabels,
      githubTarget,
      githubTarget,
      runner.namespace_id,
      runner.repository_id,
      runner.repository_id,
      limited,
      limited,
      runner.id,
      runnerLabels,
      target === null ? RUNNER_CLAIM_CANDIDATE_LIMIT : 1,
      offset
    )
    .all<RunnerCandidate>();
  return rows.results;
}

export function listRunnerCandidates(
  env: RunnerEnv,
  runner: RunnerRow,
  offset = 0
): Promise<RunnerCandidate[]> {
  if (runner.hosted_job_kind && runner.hosted_job_id)
    return queryRunnerCandidates(env, runner, {
      kind: runner.hosted_job_kind,
      id: runner.hosted_job_id,
    });
  return queryRunnerCandidates(env, runner, null, offset);
}

export async function loadRunnerCandidate(
  env: RunnerEnv,
  runner: RunnerRow,
  kind: RunnerJobKind,
  id: string
): Promise<RunnerCandidate | null> {
  return (await queryRunnerCandidates(env, runner, { kind, id }))[0] ?? null;
}

export function effectiveRunnerType(runner: RunnerRow): RunnerType {
  return runner.hosted_type ?? runner.runner_type ?? "owned";
}

export function evaluateRunnerCandidate(
  runner: RunnerRow,
  capacity: RunnerCapacity | null,
  budget: RunnerBudget | null,
  usedMinutes24h: number,
  candidate: RunnerCandidate
): EvaluatedRunnerCandidate {
  const labels = parseLabels(candidate.labels_json);
  const claim = parseJobClaim(labels, candidate.default_minutes);
  const reasons = new Set<string>();
  if (
    runner.hosted_job_id &&
    (runner.hosted_job_id !== candidate.id || runner.hosted_job_kind !== candidate.kind)
  )
    reasons.add("hosted-job-scope");
  if (runner.expires_at != null && runner.expires_at <= Date.now()) reasons.add("runner-expired");
  if (!labels || !claim.valid) reasons.add("claim-invalid");
  if (runner.repository_id !== null && candidate.repository_id !== runner.repository_id)
    reasons.add("scope");
  if (candidate.execution_kind === "signing") {
    if (
      !candidate.request_id ||
      !candidate.stage ||
      !candidate.input_digest ||
      !candidate.workflow_oid ||
      !candidate.profile_revision ||
      candidate.generation === null ||
      !candidate.nonce ||
      candidate.platform === null
    )
      reasons.add("signing-job-invalid");
    if (
      !capacity ||
      (candidate.platform === "windows" && capacity.os !== "windows") ||
      (candidate.platform === "macos" && capacity.os !== "macos") ||
      (candidate.platform === "ios" && (capacity.os !== "macos" || capacity.arch !== "arm64")) ||
      (candidate.platform === "android" && capacity.os !== "macos" && capacity.os !== "linux")
    )
      reasons.add("signing-platform");
  }
  if (labels) {
    const available = parseLabels(runner.labels_json) ?? [];
    for (const reason of runnerNetworkReasons(labels, available)) reasons.add(reason);
    if (
      candidate.network_retry_key &&
      (candidate.retry_source_runner_id === runner.id ||
        available.some((label) => label.toLowerCase() === LIMITED_CONNECT_LABEL))
    )
      reasons.add("retry-device");
    for (const label of claim.labels) {
      if (!matchesLabels([label], available)) reasons.add(`label:${label}`);
    }
  }
  for (const reason of eligibilityReasons(capacity, budget, usedMinutes24h, claim, {
    allowUnknownLegacy: true,
    explicitNeeds: hasNeedLabels(labels),
  }))
    reasons.add(reason);
  return { candidate, labels: labels ?? [], claim, reasons: [...reasons] };
}

export async function cleanRunnerSchedulingData(env: RunnerEnv, now: number): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM actions_runner_samples WHERE (runner_id,minute) IN (
      SELECT runner_id,minute FROM actions_runner_samples WHERE minute<? ORDER BY minute LIMIT ?)`
  )
    .bind(Math.floor((now - RUNNER_SAMPLE_RETENTION_MS) / 60_000), RUNNER_SAMPLE_CLEANUP_LIMIT)
    .run();
}

export function runnerCandidateLabels(candidate: RunnerCandidate): string[] {
  return parseLabels(candidate.labels_json) ?? [];
}

export async function claimRunnerCandidate(
  env: RunnerEnv,
  runner: RunnerRow,
  candidate: RunnerCandidate,
  minutes: number,
  leaseHash: string,
  now: number,
  capacityReportedAt: number | null
): Promise<boolean> {
  const cutoff = now - RUNNER_SAMPLE_RETENTION_MS;
  const usage = usageExpression(now, cutoff, "actions_github_runner_jobs");
  const signingJobGuard = `AND ((?='workflow' AND NOT EXISTS (
      SELECT 1 FROM actions_signing_runs s WHERE s.run_id=actions_runner_runs.run_id
    )) OR (?='signing' AND EXISTS (
      SELECT 1 FROM actions_signing_runs s WHERE s.run_id=actions_runner_runs.run_id
        AND s.request_id=? AND s.stage=? AND s.input_digest=? AND s.owner_id=? AND s.repository_id=? AND s.workflow_oid=?
        AND s.profile_revision=? AND s.generation=? AND s.nonce=? AND s.platform=?
    )))`;
  const runnerGuard = `EXISTS (SELECT 1 FROM actions_runners r WHERE r.id=? AND r.revoked_at IS NULL
    AND r.namespace_id=? AND r.created_by=? AND r.repository_id IS ?
    AND (r.expires_at IS NULL OR r.expires_at>?)
    AND (r.hosted_job_id IS NULL OR (r.hosted_job_id=? AND r.hosted_job_kind=?))
    AND r.labels_json IS ?
    AND (r.held_until IS NULL OR r.held_until<=?) AND r.capacity_reported_at IS ?
    AND r.capacity_json IS ? AND r.budget_json IS ?
    AND (json_extract(r.budget_json,'$.maxJobMinutes') IS NULL OR ?<=json_extract(r.budget_json,'$.maxJobMinutes'))
    AND (json_extract(r.budget_json,'$.dailyMinutes') IS NULL OR (${usage})+?<=json_extract(r.budget_json,'$.dailyMinutes'))) `;
  const runnerBindings = [
    runner.id,
    runner.namespace_id,
    runner.created_by,
    runner.repository_id,
    now,
    candidate.id,
    candidate.kind,
    runner.labels_json,
    now,
    capacityReportedAt,
    runner.capacity_json,
    runner.budget_json,
    minutes,
    minutes,
  ];
  const capacity = readRunnerCapacity(runner.capacity_json);
  const isolated = capacity?.isolation === "vm";
  const limit = isolated || candidate.kind === "github" ? (capacity?.slots ?? 1) : 1;
  const admissionGuard = `AND (?=1 OR ?='gitedge' OR NOT EXISTS (
      SELECT 1 FROM actions_runner_runs busy WHERE busy.runner_id=? AND busy.status='running'))
    AND (SELECT COUNT(*) FROM actions_runner_runs busy WHERE busy.runner_id=? AND busy.status='running')
      +(SELECT COUNT(*) FROM actions_github_runner_jobs busy WHERE busy.runner_id=? AND busy.status='running')<?`;
  const admissionBindings = [
    isolated ? 1 : 0,
    candidate.kind,
    runner.id,
    runner.id,
    runner.id,
    limit,
  ];
  const limited = runnerNetworkReasons([], parseLabels(runner.labels_json) ?? []).length ? 1 : 0;
  const retryGuard = `AND NOT EXISTS (SELECT 1 FROM actions_runner_network_retries n WHERE
    ${candidate.kind === "gitedge" ? "n.retry_key='gitedge:'||actions_runner_runs.run_id" : "n.kind='github' AND n.connection_id=actions_github_runner_jobs.connection_id AND n.github_run_id=actions_github_runner_jobs.github_run_id"}
    AND (n.source_runner_id=? OR ?=1))`;
  let claimed: { id: string } | null;
  if (candidate.kind === "gitedge") {
    claimed = await env.DB.prepare(
      `UPDATE actions_runner_runs SET status='running',runner_id=?,lease_hash=?,
        lease_expires_at=MIN(?,?+MIN(timeout_minutes,?)*60000),timeout_minutes=MIN(timeout_minutes,?),started_at=?
       WHERE run_id=? AND status='queued'
         ${signingJobGuard}
         ${admissionGuard}
         ${retryGuard}
         AND ${runnerGuard}
       RETURNING run_id AS id`
    )
      .bind(
        runner.id,
        leaseHash,
        now + RUNNER_LEASE_MS,
        now,
        minutes,
        minutes,
        now,
        candidate.id,
        candidate.execution_kind,
        candidate.execution_kind,
        candidate.request_id,
        candidate.stage,
        candidate.input_digest,
        runner.created_by,
        candidate.repository_id,
        candidate.workflow_oid,
        candidate.profile_revision,
        candidate.generation,
        candidate.nonce,
        candidate.platform,
        ...admissionBindings,
        runner.id,
        limited,
        ...runnerBindings
      )
      .first<{ id: string }>();
  } else {
    claimed = await env.DB.prepare(
      `UPDATE actions_github_runner_jobs SET status='running',runner_id=?,lease_hash=?,
        lease_expires_at=?,started_at=?,cleanup_pending=1
       WHERE id=? AND status='queued'
         ${admissionGuard}
         ${retryGuard}
         AND ${runnerGuard}
       RETURNING id`
    )
      .bind(
        runner.id,
        leaseHash,
        now + GITHUB_RUNNER_LEASE_MS,
        now,
        candidate.id,
        ...admissionBindings,
        runner.id,
        limited,
        ...runnerBindings
      )
      .first<{ id: string }>();
  }
  return claimed !== null;
}

export async function recordRunnerFailure(
  env: RunnerEnv,
  runnerId: string | null,
  now: number
): Promise<void> {
  if (runnerId === null) return;
  await env.DB.prepare(
    `UPDATE actions_runners SET consecutive_failures=consecutive_failures+1,
       held_until=CASE WHEN consecutive_failures+1>=? THEN
         ?+MIN(?,?*(1 << MIN(3,MAX(0,consecutive_failures+1-?)))) ELSE held_until END
     WHERE id=? AND revoked_at IS NULL`
  )
    .bind(
      RUNNER_FAILURE_HOLD_THRESHOLD,
      now,
      RUNNER_FAILURE_HOLD_MAX_MS,
      RUNNER_FAILURE_HOLD_BASE_MS,
      RUNNER_FAILURE_HOLD_THRESHOLD,
      runnerId
    )
    .run();
}

export async function clearRunnerFailures(env: RunnerEnv, runnerId: string | null): Promise<void> {
  if (runnerId === null) return;
  await env.DB.prepare(
    "UPDATE actions_runners SET consecutive_failures=0,held_until=NULL WHERE id=?"
  )
    .bind(runnerId)
    .run();
}

export async function githubLastSyncedRef(
  db: D1Database,
  connectionId: string,
  ref: string
): Promise<{ oid: string } | null> {
  return db
    .prepare(
      "SELECT json_extract(payload,'$.after') AS oid FROM forge_github_jobs WHERE connection_id=? AND event='push' AND status='success' AND json_valid(payload) AND json_extract(payload,'$.ref')=? ORDER BY completed_at DESC,created_at DESC,id DESC LIMIT 1"
    )
    .bind(connectionId, ref)
    .first<{ oid: string }>();
}

export async function githubLastSyncedRefs(
  db: D1Database,
  connectionId: string,
  refs: readonly string[]
): Promise<Map<string, string>> {
  if (!refs.length) return new Map();
  const rows = await db
    .prepare(
      `SELECT ref,oid FROM (
         SELECT json_extract(payload,'$.ref') AS ref, json_extract(payload,'$.after') AS oid,
           ROW_NUMBER() OVER (
             PARTITION BY json_extract(payload,'$.ref')
             ORDER BY completed_at DESC,created_at DESC,id DESC
           ) AS position
         FROM forge_github_jobs
         WHERE connection_id=? AND event='push' AND status='success' AND json_valid(payload)
           AND json_extract(payload,'$.ref') IN (SELECT value FROM json_each(?))
       ) WHERE position=1`
    )
    .bind(connectionId, JSON.stringify(refs))
    .all<{ ref: string; oid: string }>();
  return new Map(rows.results.map(({ ref, oid }) => [ref, oid]));
}

/** Release lock tags and the agents branch change constantly and are not mirrored. */
export function githubMirrorsRef(ref: string): boolean {
  return ref !== "refs/heads/agents" && !(ref.startsWith("refs/tags/") && ref.endsWith("-lock"));
}

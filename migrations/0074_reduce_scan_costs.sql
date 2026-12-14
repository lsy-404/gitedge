CREATE INDEX actions_runner_samples_minute ON actions_runner_samples(minute);

CREATE INDEX actions_runner_runs_open ON actions_runner_runs(run_id) WHERE status!='completed';

CREATE INDEX actions_github_runner_open ON actions_github_runner_jobs(created_at) WHERE status!='completed';

ALTER TABLE actions_runs ADD COLUMN outputs_settled_at INTEGER;
UPDATE actions_runs SET outputs_settled_at=created_at
  WHERE executor='container' AND check_published_at IS NOT NULL
    AND created_at<(CAST(strftime('%s','now') AS INTEGER)-86400)*1000;
CREATE INDEX actions_runs_unsettled_outputs ON actions_runs(created_at DESC)
  WHERE executor='container' AND outputs_settled_at IS NULL;

CREATE INDEX idx_github_jobs_completed ON forge_github_jobs(completed_at)
  WHERE status IN ('success','ignored');
CREATE INDEX idx_github_jobs_latest_push ON forge_github_jobs(
  connection_id, json_extract(payload,'$.ref'), completed_at DESC, created_at DESC, id DESC
) WHERE event='push' AND status='success' AND json_valid(payload);

CREATE TABLE actions_signing_global_credentials (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('apple-development','apple-developer-id','apple-connect','windows','android')),
  ciphertext TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id, repository_id, kind)
);

DROP TABLE actions_signing_team_credentials;

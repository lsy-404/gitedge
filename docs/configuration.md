# Configuration

Each Worker reads its settings from `workers/<worker>/wrangler.jsonc` (variables) and Wrangler secrets. Account-specific values and variable overrides for production belong in the ignored `gitedge.config.json` (see [deployment configuration](deploy.md#deploying-gitedge-itself)); `pnpm run config:production` renders them into `workers/<worker>/wrangler.production.jsonc`. For local development, put secrets in that Worker's ignored `.dev.vars` file. Set a production secret with:

```sh
pnpm exec wrangler secret put <NAME> --config workers/<worker>/wrangler.production.jsonc
```

## Deployment settings

Edit `settings` in `gitedge.config.json`; the starting example is [gitedge.config.example.json](../gitedge.config.example.json). `pnpm run config:production` validates and renders it without deploying. Re-deploy the stack to apply changes. Existing accounts keep their assigned group; `defaultUserGroup` applies to new accounts.

| Setting                     | Default               | Meaning                                                                                                          |
| --------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `allowPublicSignup`         | `true`                | Open password and GitHub account registration. SSO providers also have their own `allowSignup` policy.           |
| `defaultUserGroup`          | `free`                | A built-in or configured group key for new accounts.                                                             |
| `siteAdmins`                | `[]`                  | Usernames that always have site administrator access. The stored administrator flag remains managed in `/admin`. |
| `ipRpmLimit`                | `300`                 | Per-IP requests/minute, 1–100,000. A saved site-admin IP policy in D1 takes precedence.                          |
| `privateRepositoryResponse` | `not_found`           | `not_found` or `forbidden` for unauthorized private-repository requests.                                         |
| `userGroups`                | Built-in groups below | Partial overrides per group. A new group inherits the configured `free` group.                                   |

All numeric user-group quotas accept an integer: `-1` means unlimited by GitEdge, `0` means no allowance. Byte values use bytes, not GiB. Total and visibility-specific limits apply together; public and private allocations share the total allocation.

| `settings.userGroups.<group>` field | `free`  | `team`  | `admin` |
| ----------------------------------- | ------- | ------- | ------- |
| `maxRepositories`                   | 1,000   | 10,000  | -1      |
| `maxPublicRepositories`             | 1,000   | 10,000  | -1      |
| `maxPrivateRepositories`            | 1,000   | 10,000  | -1      |
| `maxStorageBytes`                   | 1 TiB   | 1 TiB   | -1      |
| `maxPublicStorageBytes`             | 1 TiB   | 1 TiB   | -1      |
| `maxPrivateStorageBytes`            | 1 TiB   | 1 TiB   | -1      |
| `maxRepositoryBytes`                | 1 GiB   | 1 GiB   | -1      |
| `maxPushBytes`                      | 256 MiB | 256 MiB | -1      |
| `rpm`                               | 120     | 600     | 1,200   |
| `builtinRunnerEnabled`              | `true`  | `true`  | `true`  |
| `maxBuiltinRunnerRunsPerHour`       | 60      | 120     | -1      |

Repository counts belong to the creating account, including repositories it creates in organizations, forks, soft-deleted repositories and queued/running imports. The private system Runner repository is excluded. New repositories, imports, retries, forks and visibility changes use these quotas. A visibility change uses the repository creator's group. The `admin` group is a quota tier; assigning it does not grant site administrator access.

Built-in runner allowance counts container workflow runs per repository per rolling hour, using the repository creator's current group. `builtinRunnerEnabled: false` or a zero run allowance prevents new container runs. Self-hosted runners retain their own host budgets and scheduling policy. Inclusion requires an available Containers deployment; it does not provision capacity or credits.

Artifacts currently reports no stored-byte usage. Total, public, private, single-repository and push byte budgets are declared and displayed, but are not enforced by GitEdge. Account Usage shows unmeasured storage explicitly. Cloudflare's own limits remain authoritative even for `-1`; see [Artifacts limits](https://developers.cloudflare.com/artifacts/platform/limits/).

Other existing settings remain under `vars`: Pages (`SITES_HOST` on Gateway and Forge, `SITE_IP_RPM_LIMIT` on Gateway), AI summaries (`AI_SUMMARIES_DISABLED`, `AI_SUMMARY_MODEL`, `AI_SUMMARY_HOURLY_LIMIT` on Forge), email (`EMAIL_FROM` on Auth), public origins and log levels. Their bindings and secrets still need separate configuration as described below. The `-1` convention applies to user-group quotas, not these service-specific settings.

## Auth

| Name                     | Kind    | Default                  | Purpose                                                                                                                  |
| ------------------------ | ------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `GITHUB_CLIENT_ID`       | secret  | none                     | GitHub OAuth application client ID. GitHub sign-in is unavailable without it.                                            |
| `GITHUB_CLIENT_SECRET`   | secret  | none                     | GitHub OAuth application client secret.                                                                                  |
| `WEBHOOK_ENCRYPTION_KEY` | secret  | none                     | Base64-encoded 32-byte key that encrypts agent webhook signing secrets.                                                  |
| `SSO_SECRETS_JSON`       | secret  | none                     | Client secrets for configured SSO providers. See [SSO configuration](sso.md).                                            |
| `GITHUB_OAUTH_BASE`      | var     | `https://github.com`     | GitHub OAuth origin; override only for GitHub Enterprise or test doubles.                                                |
| `GITHUB_API_BASE`        | var     | `https://api.github.com` | GitHub API origin; override only for GitHub Enterprise or test doubles.                                                  |
| `ALLOW_PUBLIC_SIGNUP`    | var     | none (`true` shipped)    | Public registration is open only when the value is exactly `true`.                                                       |
| `DEFAULT_USER_GROUP`     | var     | none (`free` shipped)    | Required. User group for new accounts; SSO identity creation alone falls back to `free`.                                 |
| `TOTP_ENCRYPTION_KEY`    | secret  | none                     | Base64-encoded 32-byte key that encrypts authenticator-app secrets. Authenticator apps are unavailable without it.       |
| `PUBLIC_ORIGIN`          | var     | the request origin       | Public origin used in emailed links and as the passkey relying party (`https://git.example.com`).                        |
| `EMAIL_FROM`             | var     | none                     | Sender address on a domain onboarded to Cloudflare Email Service. Required with the `EMAIL` binding.                     |
| `EMAIL`                  | binding | none                     | Optional `send_email` binding. Enables email verification and emailed password reset; both are hidden when it is absent. |
| `LOG_LEVEL`              | var     | logger default           | Minimum structured log level.                                                                                            |
| `SSO_PROVIDERS_JSON`     | var     | none                     | Provider list. See [SSO configuration](sso.md).                                                                          |
| `SITE_ADMINS`            | var     | empty                    | Comma-separated usernames that are always site administrators. See [Site administration](#site-administration).          |
| `USER_GROUP_LIMITS_JSON` | var     | built-in groups          | Same value as on the Gateway and Forge; the groups an administrator can assign.                                          |

Generate the webhook key with `openssl rand -base64 32`. Agent webhooks return an error while it is missing.

### Account security

Generate the authenticator key with `openssl rand -base64 32` and store it with `wrangler secret put TOTP_ENCRYPTION_KEY`. Keep the key stable: enrolled authenticator secrets are encrypted with it, so replacing or removing it makes every enrolled authenticator code fail until the original key is restored. Set `PUBLIC_ORIGIN` when the public hostname differs from the Worker's request host, because the WebAuthn relying party ID is that hostname. Changing that hostname invalidates registered passkeys.

Email is optional and ships disabled. To enable it, onboard a sending domain (`pnpm exec wrangler email sending enable <domain>`), then add the binding to `workers/auth/wrangler.jsonc` and `EMAIL_FROM` to its existing `vars` object:

```jsonc
"send_email": [{ "name": "EMAIL" }],
"vars": { /* existing vars */ "EMAIL_FROM": "no-reply@<domain>" }
```

See the [Email Service Workers binding](https://developers.cloudflare.com/email-service/) documentation. See [account security](account-security.md) for behavior.

### Site administration

`settings.siteAdmins` renders to `SITE_ADMINS` and lists the usernames that can open `/admin` and call `/api/auth/admin/*`. It is the way to appoint the first administrator; administrators can then grant or revoke the stored administrator flag for other users from the Users tab, and configured administrators cannot be demoted there. Group assignment accepts the built-in `free`, `team` and `admin` plus overrides from `settings.userGroups`; rendering distributes the same groups to Auth, Gateway, Forge and Actions. Administrator mutations require a password or second-factor confirmation from the last 10 minutes. Site administrators cannot be disabled until their administrator access is removed. Disabling a user revokes their browser and agent sessions and makes their tokens and Git credentials fail validation until the account is enabled again.

### Gateway and MCP

The Gateway binds the MCP Worker as `MCP` (`gitedge-mcp`); without the binding `/mcp` answers 503. The MCP Worker binds the Gateway back as `GATEWAY` and needs no secrets.

| Name        | Kind            | Default           | Purpose                                               |
| ----------- | --------------- | ----------------- | ----------------------------------------------------- |
| `GATEWAY`   | service binding | `gitedge-gateway` | Every MCP tool call goes through the public API path. |
| `LOG_LEVEL` | var             | `info`            | Minimum structured log level for the MCP Worker.      |

## GitHub OAuth

Create a GitHub OAuth application and register the callback URL `https://<gateway-host>/api/auth/github/callback`, where `<gateway-host>` is the public Gateway origin. Store the client ID and secret with `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. GitHub is used for identity only; repository access is never requested.

## Deploy

| Name                 | Kind   | Default            | Purpose                                                                                            |
| -------------------- | ------ | ------------------ | -------------------------------------------------------------------------------------------------- |
| `DEPLOY_SESSION_KEY` | secret | none               | Random value of at least 32 characters that encrypts the short-lived Cloudflare credential cookie. |
| `DEPLOY_ORIGIN`      | var    | the request origin | Origin that browser writes to Deploy must come from; set it when the public origin differs.        |

## Gateway

| Name                          | Kind | Default                        | Purpose                                                                                                                                |
| ----------------------------- | ---- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `IP_RPM_LIMIT`                | var  | `300`                          | Fallback requests per minute per client address (IPv6 clients are keyed by /64 prefix); the site-admin setting in D1 takes precedence. |
| `PRIVATE_REPOSITORY_RESPONSE` | var  | `not_found`                    | `not_found` or `forbidden`; see the README.                                                                                            |
| `USER_GROUP_LIMITS_JSON`      | var  | built-in `free`/`team`/`admin` | Optional per-group overrides. Set the same value on Forge, because Gateway enforces `rpm` and Forge enforces the other limits.         |

## Pages

| Name                | Kind | Default | Purpose                                                                                                                                |
| ------------------- | ---- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `SITES_HOST`        | var  | none    | Gateway and Forge. Base host for the host-based site scheme, for example `sites.example.com`. Unset leaves only the path-based scheme. |
| `SITE_IP_RPM_LIMIT` | var  | `1200`  | Gateway. Site requests per minute per client address, counted separately from the API limit.                                           |

The path scheme `/<owner>/<repo>/-/site/` always works and needs no DNS. To also serve `https://<owner>.<SITES_HOST>/<repo>/`, set the same `SITES_HOST` on the Gateway and Forge, create a wildcard DNS record `*.<SITES_HOST>` and add a Gateway route `*.<SITES_HOST>/*` in `workers/gateway/wrangler.jsonc` (a Custom Domain cannot be a wildcard, so use a zone route). Add `SITES_HOST` to the Public Suffix List if you can, so sibling owners cannot set cookies for each other. The host scheme has one origin per owner; the Gateway application CSP is not applied to it, and requests there never carry GitEdge credentials. Pull request previews are sandboxed on both schemes, so preview content cannot read an owner's site storage. Use a registrable domain for `SITES_HOST` that is separate from the Gateway domain, so sites are cross-site to GitEdge rather than same-site.

Pages serve public repositories only: serving private repositories would need credentials that the sandboxed path scheme and the cookie-less sites host deliberately do not have.

## Forge

| Name                     | Kind                   | Default                         | Purpose                                                                                                                                                                                                   |
| ------------------------ | ---------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USER_GROUP_LIMITS_JSON` | var                    | built-in `free`/`team`/`admin`  | Same value as on the Gateway; see the Gateway table.                                                                                                                                                      |
| `RELEASE_ASSETS`         | R2 binding             | bucket `gitedge-release-assets` | Stores release assets under `<repositoryId>/<assetId>`. `pnpm run deploy` creates the bucket when it is missing; create it manually before a manual `wrangler deploy`. Local `wrangler dev` simulates it. |
| `MERGE_QUEUE`            | Durable Object binding | class `MergeQueueDurableObject` | SQLite-backed merge queue, one object per repository and target branch. Declared with its migration in `workers/forge/wrangler.jsonc`; no setup is needed.                                                |
| `WEBHOOK_ENCRYPTION_KEY` | secret                 | none                            | Base64-encoded 32-byte key that encrypts repository webhook secrets plus the GitHub sync webhook signing secret. Required for either feature.                                                             |
| `GITHUB_SYNC_QUEUE`      | Queue binding          | `gitedge-github-sync`           | Durable GitHub synchronization jobs. `pnpm run deploy` creates the queue when missing; create it before manual Forge deployment.                                                                          |
| `LOG_LEVEL`              | var                    | logger default                  | Minimum structured log level.                                                                                                                                                                             |

Forge runs two cron triggers: every 15 minutes for repository purges and retention, and every minute to re-evaluate auto-merge settings and merge queues (at most two merges per run) and retry webhook deliveries. Auth and Forge encrypt separate records and may use independent `WEBHOOK_ENCRYPTION_KEY` values. Keep each Worker's key stable; replacing it makes that Worker's existing encrypted credentials undecryptable until the original key is restored or those credentials are rotated. Forge sets `global_fetch_strictly_public` so webhook requests can never reach private addresses.

GitHub synchronization uses the Actions Worker's `GIT_TRANSFERS` container binding and its existing runtime image to run native Git without loading repository history into Worker memory. Deploy Actions before Git when adding this binding. Each transfer has an isolated filesystem, a five-minute fetch deadline, a two-minute push deadline and a twelve-minute cleanup alarm. Transient fetch failures retry up to three times within the same deadline. Credentials are passed through process input and environment, and are excluded from durable state. The Git service locks the inbound destination and rechecks authorization after fetching. A pre-push check requires the destination to match the observed commit.

When a newer push supersedes an earlier one, an existing branch can fast-forward from its last successful synchronization if the destination still points to that commit. This applies only to a branch with the same name on both sides. Creation, deletion, tags and pull request mappings keep their original destination checks. Git rejects divergent histories.

### AI pull request summaries

Pull request summaries are optional and ship disabled. Enable them for the whole site by adding a Workers AI binding to `workers/forge/wrangler.jsonc`:

```jsonc
"ai": { "binding": "AI" }
```

Without the binding the feature is hidden: the repository setting is not offered, pull request pages show no panel and nothing is sent anywhere. Local `wrangler dev` connects Workers AI remotely and needs a logged-in account.

| Name                      | Kind    | Default                                   | Purpose                                                                                        |
| ------------------------- | ------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `AI`                      | binding | none                                      | Workers AI binding. Required for any summary.                                                  |
| `AI_SUMMARIES_DISABLED`   | var     | none                                      | Site-wide kill switch: the exact value `true` stops queuing and running summaries.             |
| `AI_SUMMARY_MODEL`        | var     | `@cf/meta/llama-4-scout-17b-16e-instruct` | Workers AI text-generation model id. Pick one with a context window of at least 24,000 tokens. |
| `AI_SUMMARY_HOURLY_LIMIT` | var     | `20`                                      | Model calls per repository per rolling hour, regenerations included.                           |

Cost and privacy:

- Each summary is one Workers AI request billed to this Cloudflare account. The prompt holds the pull request title and description, commit subjects, the changed file list and patches, at most 48,000 characters in total; larger diffs are shortened evenly and the summary is marked as truncated for readers.
- The diff leaves the Git service only to reach Workers AI in this account; GitEdge sends it nowhere else and logs only identifiers, never diff or summary text.
- A repository administrator must switch the feature on per repository (off by default). A private repository additionally needs an explicit consent to send its code to Workers AI; without it nothing is generated even if the switch is on, and a settings change that would leave summaries on for a private repository without consent is rejected. Changing either setting is recorded in the audit log.
- A summary is cached per pull request and head commit, so a commit is never summarized twice unless a writer presses Regenerate. Summaries run on the Forge Worker from a D1 queue drained by the per-minute cron, because a model call can outlast the 30 seconds `waitUntil` allows after a response; expect a summary one to two minutes after a pull request opens or its head branch moves. A pull request whose head is an agent session is summarized when it opens; later session pushes are flagged as outdated on the panel until a writer presses Regenerate.

## Git

| Name        | Kind | Default | Purpose                       |
| ----------- | ---- | ------- | ----------------------------- |
| `LOG_LEVEL` | var  | `info`  | Minimum structured log level. |

## Actions

`USER_GROUP_LIMITS_JSON` is generated from `settings.userGroups`, identically to Auth, Gateway and Forge. Actions reads `builtinRunnerEnabled` and `maxBuiltinRunnerRunsPerHour` from the repository creator's group before reserving a container run. The existing per-run execution, snapshot, output and transfer bounds still apply. Self-hosted runners use the registered host's own capacity and budgets; see [Actions](actions.md).

`RUNNER_KIT_DIGEST` (`sha256:<hex>`) is rendered by `pnpm run deploy`, which packs the runner kit (broker, launcher, signing scripts, the contracts they import and their lockfile), uploads it to the `SIGNING_ARTIFACTS` bucket as `runner-kit/<hex>` and sets the digest on the Actions Worker. Do not set it by hand. Without a valid digest and its object, `GET /api/actions/runner/kit` returns 404, launchers keep running the kit they have, and a host with no installed kit waits and retries. See [Runner kit and launcher](actions.md#runner-kit-and-launcher).

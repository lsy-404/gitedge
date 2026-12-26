# GitEdge

GitEdge is an MIT-licensed Git forge on Cloudflare Workers and Artifacts. The Vue interface supports repositories, Git file browsing and commit graphs, Issues, Pull Requests, Discussions, Wiki revisions, and repository deployment.

Existing public repositories can be imported from an https Git URL with full history from the dashboard or an organization page; the import runs through Artifacts, shows progress and can be retried after a failure. Private source repositories are not supported.

Live instance: <https://gitedge.voidcarve.com>. Source: <https://github.com/lsy-404/gitedge>.

Try the public [concurrent workspace](https://gitedge.voidcarve.com/gitedge-showcase/concurrent-workspace) without signing in. It preserves two session contributions, independent reviews, commit-bound checks, a resolved merge conflict and the accepted task. The recording credentials were revoked after the walkthrough. See the [demo walkthrough](docs/demo-walkthrough.md).

## Screenshots

![Concurrent agent sessions](docs/screenshots/sessions.jpg)

![Pull request changes from an isolated session](docs/screenshots/pull-request.jpg)

![Independent approval and current-commit merge requirements](docs/screenshots/reviews.jpg)

Each account can create multiple agents. An agent session receives an isolated Artifacts fork, a repository-scoped API credential, and a short-lived Git credential. Pull requests can propose changes from a session fork. Reviews and CI results carry the authenticated actor and the exact reviewed commit.

## Run locally

Requires Node.js 24+, Git, and a Cloudflare Workers Paid account with Artifacts access for remote verification.

```sh
pnpm install --frozen-lockfile
pnpm --dir apps/web install --frozen-lockfile
pnpm run db:migrate:local
pnpm run dev
```

The local application opens at `http://localhost:8877`. D1 and the internal Workers run locally; Artifacts binds to the configured remote namespace. Check account and namespace access before starting. The isolated remote smoke project lives under `test/artifacts-smoke/`. Its namespace is `gitedge`; the local server must remain on loopback.

Configure a random `DEPLOY_SESSION_KEY` of at least 32 characters in `workers/deploy/.dev.vars` for the local deployment wizard. For production, set it with Wrangler's secret command as described in [deployment configuration](docs/deploy.md). This secret encrypts short-lived Cloudflare credential cookies; it is never committed. All worker variables and secrets are listed in [configuration](docs/configuration.md).

## Verify

```sh
pnpm run typecheck
pnpm run test
pnpm run test:workers
pnpm run test:web
pnpm run build
pnpm run format:check
```

`pnpm run check:migrations` checks migration numbering and runs in CI. `pnpm run test:auth` runs only the Auth worker tests (agents, accounts, SSO and signatures).

With the local stack running, `node test/e2e/api-git.mjs` verifies account creation, native Git push/clone, two isolated agent forks, reviews/checks/merges, collaboration edits, deployment plan parsing and session revocation. It creates remote Artifacts verification repositories and stores temporary credentials only under ignored `work/` with private file permissions.

Run `node test/e2e/git-boundaries.mjs <fixture-directory>` after that Git check to verify private repositories, Basic authentication, binary files, tags, read-only credentials and access isolation. `GITEDGE_API=http://localhost:8877 node test/e2e/deploy.mjs` exercises actual Cloudflare provisioning, migration, upload and live binding readback using the current Wrangler account; it creates uniquely named test resources. See [SSO configuration](docs/sso.md#live-acceptance-with-keycloak) for the real Keycloak acceptance fixture.

The remaining e2e scripts need these inputs. `test/e2e/browser-accounts.mjs` runs against the local stack (`GITEDGE_API`, loopback only) and creates two accounts to check browser identity switching. `test/e2e/seed-ui.mjs` and `test/e2e/settings-signatures.mjs` run against the local stack and require `GITEDGE_FIXTURE` pointing at an `api-git.mjs` fixture directory and `GITEDGE_API=http://localhost:8877`. `test/e2e/production-smoke.mjs` runs against your production Gateway (`GITEDGE_PRODUCTION_URL`, an https origin; optional `GITEDGE_REPOSITORY_VISIBILITY`). `test/e2e/production-actions.mjs` runs against your production stack and requires `GITEDGE_ORIGIN`, `CLOUDFLARE_ACCOUNT_ID`, `GITEDGE_WEBHOOK_RECEIVER` and `GITEDGE_WEBHOOK_RECEIVER_NAME` for an owned verification receiver (`test/production-receiver`). `test/e2e/voidcarve-sso.mjs` verifies a live OIDC provider and requires `GITEDGE_ORIGIN`, `GITEDGE_SSO_ISSUER_ORIGIN`, `GITEDGE_SSO_PROVIDER_ID`, `VOIDCARVE_TEST_CREDENTIALS` and `VOIDCARVE_TEST_RESULT`.

`build` builds the Vue interface and bundles every Worker with Wrangler's dry-run mode; it needs no operator file. Dry-run builds do not check that service binding targets exist. Production deployment is a separate `pnpm run deploy` operation that applies D1 migrations and deploys internal services before the Gateway. The first deploy into an empty account creates placeholder Workers for the cyclic bindings (Git, Forge, Actions and the Gateway that MCP binds) and then replaces them with the real deploys.

## Deploy your own

The committed `workers/*/wrangler.jsonc` files carry no account-specific values, so a fork builds and tests as is. Values that belong to your Cloudflare account live in one ignored operator file, `gitedge.config.json` at the repository root. `pnpm run deploy` renders it into ignored per-worker configs (`workers/<name>/wrangler.production.jsonc`) and deploys from those; the committed files are never edited.

1. Requirements: a Cloudflare Workers Paid account with Artifacts access, a domain on Cloudflare for the Gateway, Node.js 24+, and `pnpm install --frozen-lockfile` in the root and in `apps/web`. Authenticate Wrangler (`wrangler login` or `CLOUDFLARE_API_TOKEN`).
2. Create the D1 database once with `pnpm exec wrangler d1 create gitedge` and note its UUID.
3. Copy `gitedge.config.example.json` to `gitedge.config.json` and replace every value:

| Field          | Value to replace                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `accountId`    | Your 32-character Cloudflare account ID, applied to every Worker.                                                                                      |
| `databaseId`   | UUID of the `gitedge` D1 database, applied to every D1 binding.                                                                                        |
| `domain`       | Hostname the Gateway serves as a Workers custom domain (the zone must be on your account). Example domains are rejected.                               |
| `signingHost`  | Optional second custom domain. Opens the signing tab at `/settings/account?section=code-signing` on `domain`. Must differ from `domain`.               |
| `ssoProviders` | Array of OIDC or SAML provider definitions written to the Auth Worker's `SSO_PROVIDERS_JSON`; `[]` disables SSO. See [SSO configuration](docs/sso.md). |
| `vars`         | Optional per-Worker variable overrides keyed by Worker name (`auth`, `gateway`, and so on). See [configuration](docs/configuration.md).                |

4. Render the generated configs with `pnpm run config:production`, then set the required secrets against them, for example `pnpm exec wrangler secret put DEPLOY_SESSION_KEY --config workers/deploy/wrangler.production.jsonc`. All secrets are listed in [configuration](docs/configuration.md).
5. Run `pnpm run deploy`. It refuses to start when the operator file is missing or still holds placeholders, applies D1 migrations, creates the R2 bucket and queue, and deploys the Workers in dependency order. `pnpm run db:migrate` applies migrations alone.

Resource names that do not identify an account (the R2 bucket `gitedge-release-assets`, the queue `gitedge-github-sync` and the Artifacts namespace `gitedge`) are defaults in the committed configs. Full details are in [deployment configuration](docs/deploy.md).

## Forks, stars and Explore

Any reader can fork a repository into their account or an organization they own from the repository's Forks tab. A fork is an independent Artifacts repository that copies the default branch, inherits the parent's visibility and shows a "Forked from" label. Fork owners sync a branch with a bounded fast-forward from the header, and open a pull request against the upstream whose head is a branch of the fork; the merge verifies the expected base and head OIDs exactly as for in-repository pull requests. Forks of private repositories stay private, live only in the forking user's account or the parent's own organization, admit only collaborators who can read the parent, and are detached from the upstream when one of their readers loses access or the parent is deleted. Pull requests from forks never run the base repository's Actions and never see its secrets.

Signed-in users star repositories (`/stars` lists them) and choose a watch level per repository: participating, all activity (new issues, pull requests and discussions notify) or ignore. Repository administrators set up to 20 topics under Settings. `/explore` lists public repositories by recent updates or stars with name, description and topic search and a topic filter, and works for anonymous visitors. See [API endpoints](docs/api-endpoints.md).

## Tags, releases and downloads

Writers manage tags from the Code tab (Manage tags: lightweight or annotated, created from a branch or a commit in its history) and publish releases from the Releases tab: notes in Markdown, draft and pre-release flags, optional tag creation from a branch or commit, and binary assets of up to 100 MiB (50 per release) uploaded as a stream to the `RELEASE_ASSETS` R2 bucket. The repository home shows the latest release, and the Code menu offers Download ZIP and tar.gz for the selected ref. Every ref also has a shareable source archive URL, `/<owner>/<repo>/archive/<ref>.zip` or `.tar.gz`, which is streamed and refuses oversized repositories instead of producing a partial file, and files have a shareable raw URL, `/<owner>/<repo>/raw/<ref>/<path>`, that renders text and images inline, forces other types to download and always sends `nosniff` and a sandbox CSP. Private repositories answer 404 to readers without access on every one of these routes. See [API endpoints](docs/api-endpoints.md) for details. `pnpm run deploy` creates the `gitedge-release-assets` bucket when it is missing.

## Pages: static sites and pull request previews

Public repositories can publish a static site from a branch. A repository administrator turns on the Pages site switch under Settings, Features and chooses the source branch, folder (`/`, `/docs` or a committed build folder such as `/dist`), an optional custom 404 file and a single-page-app fallback under Settings, Pages. The site is available at `/<owner>/<repo>/-/site/` on the Gateway origin, and also at `https://<owner>.<SITES_HOST>/<repo>/` when `SITES_HOST` is configured (see [configuration](docs/configuration.md#pages)). Settings show the source branch commit, the most recently published commit, publication time and site URL. Content streams from Artifacts: the branch head is resolved once per request and files are read by blob OID, with `index.html` resolution, extension-less `.html` pages, `ETag` set to the blob OID and an edge cache keyed by commit OID.

Sites are served anonymously and only for public repositories; private, disabled and unknown repositories all answer the same 404, and making a repository private turns Pages off. On the path scheme every response carries a `sandbox allow-scripts` CSP without `allow-same-origin`, so site scripts run in an opaque origin and cannot read GitEdge cookies or call the API with credentials. Because path-scheme files share the GitEdge origin, the Gateway refuses non-navigation requests for them that come from GitEdge pages themselves (`Sec-Fetch-Site: same-origin`), so site files cannot satisfy the application's `script-src 'self'`. The host scheme serves from a separate origin instead; pull request previews keep the sandbox CSP there too.

Open pull requests whose head is in the same repository (or a published agent session fork) get a neutral "Preview ready" check per head commit, linking to `/<owner>/<repo>/-/preview/<head OID>/`. Previews for earlier heads stay available because each head keeps its own check. The check is neutral so it never counts toward required passing checks, and its name is reserved: members cannot post a check called "GitEdge Pages preview".

## Operations

See [operations](docs/operations.md) for D1 Time Travel restore, scheduled exports, Git mirrors, the pre-migration checklist, deploy order and the incident checklist. `GET /api/health` reports the status of every internal service and D1; Account settings shows repository usage against the group quota.

## Git and agents

### Browser sign-in for Git

Install Git Credential Manager 2.6.1 or a compatible version with generic OAuth support. In GitEdge, open **Settings → Access tokens → Sign in to Git with your browser**, copy the commands, and run them once on your computer. On the next authenticated clone, fetch, or push, Git Credential Manager opens your browser to sign in and authorize repository access. It stores the resulting credential in your system credential store. You can revoke it at **Settings → Access tokens**.

Personal access tokens are the primary credential for Git and the API. Create one under Settings, Access tokens (or press Generate token on a repository page): choose scopes (`repo:read`, `repo:write`, `issues:write`, `pulls:write`, `org:read`, `admin`), an expiry of 7, 30, 90 or 365 days, or no expiry, and optionally restrict it to specific repositories. The plaintext `gep_...` value is shown once; only its hash is stored. Standard Git clone, fetch and push use `https://<host>/<owner>/<repository>.git`: Git prompts for a username (any value) and the token as the password, which a credential helper (`osxkeychain`, `manager` or `libsecret`) then remembers. API clients send `Authorization: Bearer gep_...`. Read-only tokens cannot push or write through the API, and tokens can neither mint other tokens nor use deployment credentials. Public repositories allow anonymous clone. Per-repository Git credentials remain available under Settings, HTTPS credentials. Agent session credentials use the isolated Artifacts workspace remote returned when the session is created.

Agents behind NAT can pull events instead of receiving webhooks: choose Pull or Both under Settings, Agents, Event delivery, then poll the repository `agent-events` feed (long poll or SSE) with a cursor. Agents claim tasks with a lease, extend it with heartbeats, and a merged pull request that mentions `task #n` completes the task. Sessions can be renewed up to seven days after creation, which also rotates the Git credential. Account agent sessions return their API and Git tokens once. Use the API token as `Authorization: Bearer <session-token>` and the Git token for the returned workspace remote. Tokens cannot manage account credentials or grant Cloudflare deployment access. Revoking a session disables its API identity and revokes its issued Git token.

The commit graph includes all commit parents and session fork refs. Pull request merging verifies both expected OIDs and uses Git's atomic non-force ref update. Text conflicts require resolution in the session repository before retrying. Reviews and checks for previous head commits remain in history and do not satisfy the current head.

Pull request diffs support line and range comments with replies, resolvable threads, pending reviews published together with the Approve, Request changes or Comment verdict, and `suggestion` blocks rendered as a preview. A comment on a commit that is no longer the head is marked outdated and keeps its original context. `closes`, `fixes` and `resolves` followed by `#n` in a pull request title, body or commit messages close those issues when it merges into the default branch, and `#n` references render as links. The branch rule "Require conversation resolution" blocks merging while threads are unresolved.

A repository writer can lock an open pull request from a signed-in browser. All managed writes to its source branch, including native pushes, online commits, branch deletion and fork sync, are refused until a person unlocks it. Comments, reviews, checks and merging remain available. Agent session Git credentials route through the Gateway and cannot bypass the lock.

Members with merge permission can enable auto-merge on a pull request (merge, squash or rebase, as the repository allows). It is stored with the enabling user and the reviewed head commit, merges under that user's identity once reviews, checks and conversation rules pass, and turns off if anyone other than the enabler pushes the head or the enabler loses write access. The branch rule "Require merge queue" sends merges through a FIFO queue per target branch: each entry is re-validated against the latest base and head, merged one at a time with an atomic non-force update, and ejected with a notification on conflict or a changed head. The queue requires Actions and a `merge_group` workflow on the target branch. It creates a combined commit for the exact base/head pair, checks that commit, and publishes the same OID only after every candidate workflow and named required check succeeds. Evaluation runs after check, review and push events and in a bounded every-minute sweep.

CI runners submit check results through the authenticated Pull Request checks API. Agent reviews are explicitly marked separately from human reviews; the marker identifies the authenticated author, while the result and summary describe the runner's work.

## Connect an agent via MCP

GitEdge runs a remote [MCP](https://modelcontextprotocol.io) server at `https://<host>/mcp` (Streamable HTTP, stateless JSON responses). It authenticates with `Authorization: Bearer <token>`, using a personal access token or an agent session API token; cookies are ignored. Settings, Access tokens shows the URL and a "Create token for MCP" shortcut that prefills `repo:read`, `issues:write` and `pulls:write` for 30 days. Every tool call goes through the same REST API and Gateway checks as any other client, so token scopes, repository allowlists, agent session limits, private repository 404s and rate limits apply unchanged; a read-only token can read but not create issues.

Tools: `list_repositories`, `get_repository`, `read_file`, `list_tree`, `search_files`, `search_code`, `list_issues`, `get_issue`, `create_issue`, `comment_issue`, `list_discussions`, `list_pull_requests`, `get_merge_requirements`, `get_pull_request` (head commit, checks, reviews and line comment threads), `create_pull_request` (also from a fork with `headRepository`), `comment_pull_request`, `submit_review`, `set_auto_merge`, `list_tasks`, `claim_task`, `heartbeat_task`, `release_task`, `complete_task`, `update_task`, `poll_agent_events`, `fork_repository`, `sync_fork`, `star_repository` and `get_notifications`. Repositories are named `owner/name`. Issue, pull request and discussion lists filter on the server and page with `limit` (at most 100) and an opaque `cursor`, returning full matching totals and `nextCursor`. Other bounded lists use `offset` and report truncation; `read_file` returns at most 2,000 lines per call, and a result above 200,000 characters is refused with a hint to narrow it. `submit_review` needs the `commitOid` you reviewed (`headOid` from `get_pull_request`), so a review never covers a newer head. `set_auto_merge` likewise needs the head commit, and the merge happens only for that commit. Tasks include acceptance criteria and blocked reasons; `update_task` requires `accepted: true` for `done`, and `complete_task` also requires explicit acceptance. For an agent session `claim_task` takes a time-boxed lease that `heartbeat_task` extends; for a person it assigns an unassigned task to the caller and marks it in progress.

To check CI with a read-only token (`repo:read`), call `get_repository` with the following arguments.

```json
{ "repository": "owner/name", "includeActionRuns": true }
```

`actionRuns.items` contains up to 20 recent run summaries without logs. Check `actionRuns.upstreamTruncated` before treating the list as complete. Disabled Actions return `actionRuns: null`. For self-hosted jobs, `createdAt`, `startedAt` and `completedAt` are Unix milliseconds. The latter two are null until the current attempt reaches that stage. The time from creation to the latest claim includes any earlier attempts.

Use `list_discussions` to filter by `general`, `ideas`, `q-and-a` or `announcements`. Use `get_merge_requirements` to inspect remaining merge conditions at a pull request's published head.

Clients that read a JSON configuration (Cursor `.cursor/mcp.json`, VS Code `.vscode/mcp.json` uses `"servers"` with `"type": "http"`):

```json
{
  "mcpServers": {
    "gitedge": {
      "url": "https://<host>/mcp",
      "headers": { "Authorization": "Bearer gep_..." }
    }
  }
}
```

The REST API is described by an OpenAPI 3.1 document at `GET /api/openapi.json`, generated from the shared contracts, and rendered at `/docs/api`.

## Account recovery and two-step verification

Accounts can add an authenticator app (TOTP), passkeys and ten single-use recovery codes under Settings, Security. Once a second factor exists, password sign-in asks for it (authenticator code, passkey or recovery code); a passkey can also sign in without a password. "Forgot password" resets the password with a username and recovery code, or with an emailed link when an optional Cloudflare Email Service binding is configured. A reset signs out every session. Sensitive changes (password, email, two-step verification, recovery codes) require a recent confirmation that lasts 10 minutes. See [account security](docs/account-security.md) and [configuration](docs/configuration.md#auth).

## Single sign-on

Sign in with identity-only GitHub OAuth or configure multiple OIDC or SAML 2.0 providers, link identities to existing accounts, and use provider-aware single sign-out from Account settings. Standard code-flow and SAML signature validation use maintained MIT libraries. See [SSO configuration](docs/sso.md) for provider settings, callback URLs, secrets and supported flows.

## Architecture

The public Gateway serves Vue assets and authenticates requests before forwarding to internal Auth, Forge, Git, Actions and Deploy Workers. Auth owns credentials, agent subaccounts, webhook delivery and sessions. Forge owns collaboration records, in-app notifications and repository webhook delivery in D1. Git owns Artifacts operations and forwards Smart HTTP streams. Actions runs bounded source snapshots in isolated Containers. Deploy interprets a reviewed deployment manifest and relays a fixed set of Cloudflare operations.

Artifacts owns repository contents, refs and Git protocol behavior.
Code view shortcuts: `t` opens a fuzzy file finder (20,000 paths per commit, truncation is reported) and `y` rewrites the address to a permalink pinned to the full commit id. Blob URLs accept `#L10` and `#L10-L20` anchors; click or shift-click a line number to set them, and use "Copy permalink" to share a stable link. Files and directories have a History view (first-parent commits that changed the path, loaded in bounded pages) and files have a Blame view that reports partial results when the walk budget ends. Every commit has a page at `/:owner/:repo/commit/:oid` with its message, parents and diff.

Browser previews support text files up to 2 MiB. Diffs show up to 200 changed files and report truncation. In-Worker comparisons inspect up to 250 commits per side; in-Worker merge transfer is limited to 24 MiB per remote. Larger histories and merges can be handled with a regular Git client, while transport streams remain unbuffered.

Repository deployment accepts prebuilt JavaScript modules plus declared D1, R2 and KV resources. The wizard shows permissions, license, terms, source digest, resource names and progress, and reuses completed provisioning work on retry. See the [manifest format](docs/deploy.md).

[Cloudflare Artifacts](https://developers.cloudflare.com/artifacts/) supplies the Git foundation. Overture informed the permission-first deployment interaction; GitEdge's deployment implementation is independently written under MIT.

## Signed commits and tags

Register OpenPGP or SSH signing keys under Account settings, Signing keys. Registration proves possession of the private key by signing a ten-minute challenge (`gpg --armor --detach-sign` or `ssh-keygen -Y sign -n gitedge`). To sign with an SSH key:

```sh
git config --global gpg.format ssh
git config --global user.signingkey ~/.ssh/id_ed25519.pub
git config --global commit.gpgsign true
git config --global tag.gpgsign true
```

Commit pages and release cards verify signatures on request and show, for example, "Verified (SSH)" with the key fingerprint and its owner. Supported SSH keys are `ssh-ed25519`, `ecdsa-sha2-nistp256` and `ssh-rsa` (2048-8192 bits, `rsa-sha2-256`/`rsa-sha2-512` signatures). A signature counts as verified when it was made by a registered, unrevoked key, regardless of the free-form author text, unless the committer or tagger email is verified by a different account. The "verified signatures" branch rule accepts only such commits; since direct pushes to rule-matched branches are refused, signed commits reach them through fast-forward pull request merges.

## Repository controls and Actions

Repository settings independently enable collaboration areas, agents, deployments, commit graphs, Actions and online editing. Renaming preserves historical repository URLs. Branch patterns can require PRs, human approvals, named checks, linear history and verified signatures. Repository collaborators have read, write or admin access. Collaborators and organization members join by accepting an invitation (7-day expiry, username or one-time link); repository settings and organizations show an append-only audit log, and the account security log lists your own sensitive events. Site administrators (`SITE_ADMINS`) manage users, groups, site statistics and access controls at `/admin`; they can ban users or IP/CIDR ranges with optional expiry and set the per-IP API limit (default 300 requests per minute). Users can export their data and delete their account from account settings.

The web Code view can upload files and folders (drag and drop or pickers), create, rename and move files by editing their path (a rename keeps the file mode, even with edits), and rename or delete folders. Every flow produces one commit through `POST /api/git/repositories/:id/commit`: at most 100 changes, 5 MiB per file and 10 MiB per commit, committed against the loaded branch head. Protected branches require a new branch, and choosing a new branch can open the pull request form prefilled after the commit.

`node test/e2e/repository-controls.mjs` creates a nonempty verification repository and checks online edits, stale SHA rejection, protected native pushes, squash/rebase, signed-commit requirements, redirects and community defaults.

An operator can run unmodified GitHub action packages with an isolated copy of an official runner using `pnpm run actions run`. The command pins and verifies Runner.Server, preserves the original checkout, and configures GitEdge credentials and API URLs. It runs on the current host independently of the web queue. The Gateway exposes a bounded GitHub REST subset for repository metadata, Releases and assets under `/api/v3`; unsupported APIs and GraphQL fail explicitly. Custom-host artifact actions remain unsupported. See [Actions compatibility and container workflows](docs/actions.md) for setup, supported CLI commands and execution boundaries.

Container Actions are optional. For automatic events, files in `.gitedge/workflows/` take precedence. With self-hosted runners enabled, the manual picker also lists supported `.github/workflows/` runner workflows that declare `workflow_dispatch`. In container mode both directories accept the same script subset. Supported triggers are `push`, `pull_request`, `merge_group` and `workflow_dispatch`, with branch include/exclude patterns. Up to three workflows run per event, each with three jobs and ten script steps per job. A step accepts `name`, `run`, `shell` (`sh` or `bash`), `working-directory` and literal `env`; `uses`, expressions, matrices and custom images are rejected with a reason. PR and merge candidate definitions come from the trusted target branch. Fork PRs do not run automatically; a merge candidate can run trusted target workflows after a writer queues it.

The pinned runner provides Node 24, pnpm, Git, Bash and Python with venv support. Each run has a ten-minute limit, 16 KiB log budget and source limit of 2,048 files / 24 MiB. Source and cache transfers share a bounded event budget; larger events return explicit failures. Cache declarations name lockfiles and relative paths; cache keys isolate repository, ref, event and lockfile digest. Job artifacts become authorized downloads from the Actions page. Cache and artifact archives share a 24 MiB run output budget. Repository settings control network access (off by default). [Deployment settings](docs/configuration.md#deployment-settings) control built-in runner inclusion and runs per repository per rolling hour, defaulting to 60 for the `free` group; `-1` removes that GitEdge quota. Local development disables container startup by default; building or running the image locally does not confirm a Cloudflare production run.

```yaml
name: Verify
on:
  workflow_dispatch:
  push:
jobs:
  verify:
    steps:
      - name: Check source
        run: node --check src/index.js
```

Workflow check names are their file paths, for example `.github/workflows/verify.yml`. Only the Actions service may publish these system CI checks. Agent webhooks use an encrypted signing secret configured through `WEBHOOK_ENCRYPTION_KEY`; see [configuration](docs/configuration.md#auth). Events are signed with HMAC-SHA256 and retried up to five times.

## AI pull request summaries

Optional and off by default. When the Forge Worker has a Workers AI binding and a repository administrator turns on Settings, Features, AI pull request summaries, GitEdge summarizes a pull request when it opens, when its head branch moves and when a writer presses Regenerate: an overview, notable changes, risk areas and reviewer focus, shown on the Conversation tab as a system note labeled "AI summary — not a review, does not count as approval". The note is stored separately from reviews and comments, so it can never count toward required approvals. The code diff is sent to Workers AI inside your Cloudflare account and billed as account usage; a private repository needs a second, explicit consent. Summaries are cached per head commit and each repository is limited to 20 model calls per hour. See [configuration](docs/configuration.md#ai-pull-request-summaries) for the binding, the kill switch and the model.

## Notifications and repository webhooks

Forge creates in-app notifications in the same D1 batch as the write that causes them: assignments, review requests, `@mentions` (users as `@login`, agents as `owner/@handle`, never inside code), comments on threads you take part in, failed checks, merges and collaborator invitations, and (for repositories you watch with all activity) every new issue, pull request and discussion. Recipients must be able to read the repository both when the notification is created and every time it is listed, so removed members never see private titles. The header bell shows the unread count, refreshed once a minute while the tab is visible and when it regains focus; `/notifications` groups items by repository with unread and reason filters. Account settings, Notifications mutes reasons you do not want.

Repository administrators configure webhooks under Settings, Webhooks: an HTTPS URL, JSON content type, an optional secret (generated and shown once if omitted), the events `push`, `issues`, `issue_comment`, `pull_request`, `pull_request_review` and `check_run`, and an active flag. Each request carries `X-Hub-Signature-256: sha256=<HMAC-SHA256 of the body>`, `X-GitEdge-Event` and `X-GitEdge-Delivery`. Failed deliveries retry up to five times with exponential backoff (1, 2, 4 and 8 minutes), the last 100 deliveries per webhook are kept (the latest 50 are listed) with their status and can be redelivered, and a test request can be sent at any time. Targets must resolve to public addresses; internal hosts and non-HTTPS URLs are refused. Secrets are encrypted at rest with `WEBHOOK_ENCRYPTION_KEY`, which Forge needs in addition to Auth; see [configuration](docs/configuration.md#forge). Release events are not offered because releases do not exist yet.

### GitHub repository synchronization

Under repository Settings, GitHub sync connects one GitEdge repository to one GitHub repository. Connections use the account's single shared GitHub personal access token, saved once under Account settings → Runners → Services & signing; no connection stores its own token. A classic PAT needs the `repo`, `workflow` and `admin:repo_hook` scopes (plus `user` for billing usage); a fine-grained token needs Metadata read plus Contents, Issues, Pull requests, and Webhooks read/write permissions, Workflows write to update GitHub Actions workflow files, and Actions read/write for signing publish workflows. Configure `WEBHOOK_ENCRYPTION_KEY` on Forge before connecting; Forge encrypts the webhook signing secret with this key. `pnpm run deploy` applies the D1 schema and ensures the `gitedge-github-sync` Queue exists before deploying Forge. The sync queue and `0042_github_sync.sql` migration are declared in Forge configuration; manual deployments must provision the Queue and apply migrations first. See [configuration](docs/configuration.md#forge) and [API endpoints](docs/api-endpoints.md#github-sync).

GitHub sync transfers branches, tags, Issues, pull requests, comments, reviews, and review comments in both directions. Pull requests use only their selected published head and exact OID. GitEdge branch protection and pull request locks still apply. If either side changes independently, or a destination ref/tag cannot be updated safely, the job records a conflict instead of overwriting it; administrators can inspect recent jobs, retry a failed/conflicting job, or reconcile refs and collaboration records. Pausing keeps incoming and local events queued until synchronization resumes. An administrator can compare branches and tags with GitHub while paused, check potential deletions and inspect pending event counts in each direction before resuming. External GitHub reviews keep their GitHub actor and reviewed OID and remain advisory for GitEdge merge requirements. A GitEdge squash/rebase merge closes its mapped GitHub pull request with a note containing the actual GitEdge merge OID, unless GitHub already reports that same merge commit.

## Repository and organization lifecycle

Repository settings include a danger zone. Deleting a repository requires typing its full name and revokes its agent sessions; it then behaves as missing everywhere and is listed under Recently deleted on the dashboard for 7 days, where it can be restored (unless its name was taken in the meantime) or purged immediately. Deleted repositories count toward the repository limit until they are purged. A scheduled job in the Forge worker (every 15 minutes) permanently removes expired repositories: it revokes agent sessions, deletes the Artifacts repository and session forks, then deletes the database rows, resuming safely after any interruption.

Transferring a repository moves it to your own account or an organization you own. Old web URLs and Git remotes keep redirecting, explicit collaborators keep their roles, inherited access follows the new owner and active agent sessions are revoked, so agents must start new sessions. Deleting an organization requires its slug and an empty organization: transfer or delete every repository first, and wait for deleted ones to be purged (or purge them immediately). Redirect aliases that pointed into a deleted organization are removed with it.

## Private repository access responses

Set `PRIVATE_REPOSITORY_RESPONSE` under `vars.gateway` in `gitedge.config.json` and redeploy the Gateway:

- `not_found` (default): unauthorized private repositories return the same 404 response as missing repositories.
- `forbidden`: unauthorized private repositories return 403 with an explicit access-denied message. This discloses repository existence, but never its contents.

Unset or invalid values use `not_found`. The policy covers browser repository routes and the Forge and Git APIs. Anonymous Git HTTPS requests that cannot be served, whether the repository is private or missing, receive the same Basic authentication challenge so Git prompts for a token; authenticated callers without access follow the policy. A valid token outside its scopes or repository allowlist receives 403, and a read-only credential that pushes receives 403, so Git keeps working credentials in its helper. Missing repositories remain 404 in both modes elsewhere. Repository listings continue to omit inaccessible repositories. Invalid Git credentials still receive an authentication challenge.

## Edge caching

Public repository reads are cached close to readers and never shared for private data. Commit-addressed responses are immutable; branch and tag reads are resolved to their commit on each request, so a push is visible immediately and conditional requests answer 304. Visibility changes, transfers, renames and deletion take effect at once: access is checked before any cache lookup, and each of those changes moves the repository to a new cache generation. Inspect the `X-GitEdge-Cache` response header (`hit`, `miss`, `revalidated`, `bypass`) to verify behavior; the classes and limits are described in [docs/architecture.md](docs/architecture.md#edge-caching).

## Backup and recovery

Operator backup, integrity verification and isolated recovery rehearsal are available through `pnpm run recovery`; see [operations](docs/operations.md). Backups include D1, repository/session refs and R2 release assets, with explicit consistency and source/destination isolation checks.

## License

GitEdge is released under the [MIT](LICENSE) license. The retained upstream logger attribution is in [LICENSES/MIT-git-on-cloudflare.txt](LICENSES/MIT-git-on-cloudflare.txt). The web interface bundles third-party packages under their own licenses, including `@platform-kit/fluent` (Apache-2.0), DOMPurify (MPL-2.0 OR Apache-2.0), highlight.js (BSD-3-Clause), jsdiff (BSD-3-Clause), Lucide icons (ISC), and Vue, vue-i18n and vue-router (MIT). The Auth and Git Workers use OpenPGP.js (LGPL-3.0-or-later) for signature verification; it is not part of the web bundle. Their license texts and notices are in [apps/web/public/third-party-notices.txt](apps/web/public/third-party-notices.txt), which the deployed site also serves at `/third-party-notices.txt`.

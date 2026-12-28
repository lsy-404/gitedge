# Account Runner signing

Signing runs use the private account Runner repository and the same generic runner registrations as other GitEdge and GitHub jobs. The Actions Worker owns profile approval, encrypted credential storage, request state and artifact storage. A runner is eligible when its reported operating system, architecture, labels and tools satisfy the signing profile and workflow requirements. No separate signing registration, dedicated-host approval or OS service identity is required. The intended deployment uses one Mac broker and two Windows brokers, all registered as generic runners.

## Runner setup

Install the broker and platform toolchain on each host, then register it with the standard `register-gitedge` command for the account Runner repository. Keep the GitEdge registration token and local runner state private. The broker stores the returned GitEdge runner credential; private keys and long-lived secrets stay encrypted on the server and never reach a runner; see [Credential flow](#credential-flow).

macOS and iOS profiles need Apple's command line tools for verification, stapling and packaging; signing itself uses a pinned `rcodesign` that the client installs. Windows profiles need the approved Microsoft signing tooling. Android profiles need a Java runtime and Android SDK build-tools on a macOS or Linux host. The broker reports its real OS, architecture and available tools so the scheduler can match requirements; custom labels do not change the host platform.

## Signing runtime

The signing scripts are part of the runner kit that every GitEdge deployment publishes (see [Runner kit and launcher](actions.md#runner-kit-and-launcher)). `scripts/signing/` and `packages/contracts/signing-native.mjs` ship in the kit, and their dependencies are pinned by the kit's lockfile in `packages/runner-kit/`. A broker running under the launcher already has the signing client of its kit installed, so a signing claim downloads nothing: the broker starts `scripts/signing/client.mjs` from its own kit directory. Signing runs are dispatched like other runs; there is no separate signing digest.

### On the runner

A runner needs Node.js 24 or newer, pnpm, network access to the GitEdge origin and the npm registry (or a warm pnpm store) for kit installation, and the platform tools below. The kit lives under `runner-kit/` in the broker state directory, which must be readable by the account that runs jobs. Before the platform step the signing client verifies Node, its dependencies and these tools, and fails with a specific reason such as `preflight_python`, `preflight_dependency` or `preflight_tool_rcodesign`. The reason and a short detail appear on the signing request.

- macOS and iOS: Python 3.12 or newer (`PYTHON` selects the interpreter, default `python3`), `codesign`, `lipo` and `ditto`; macOS also needs `plutil`, `tar`, `spctl` and `xcrun stapler`, DMG stages `hdiutil`, and iOS `security`, `openssl` and `xcrun vtool`. Signing stages (`sign`, `dmg_sign`, `ios_sign`) also need network access to `github.com` and to Apple's notarization upload bucket on S3: preflight installs `rcodesign` 0.29.0 from the apple-codesign release on GitHub, verifies the archive's SHA-256 against the digest pinned in `scripts/signing/apple-remote.mjs`, and caches it under `~/Library/Caches/gitedge` of the account that runs jobs (`$XDG_CACHE_HOME/gitedge` or `~/.cache/gitedge` on Linux). A failed download or digest reports `preflight_tool_rcodesign`. Xcode's `notarytool` and `xcodebuild` and a signing keychain are not used.
- Windows: PowerShell 7 (`pwsh`) and the approved Microsoft signing tooling.
- Android (macOS or Linux): a JDK with `javac` (`JAVA_HOME/bin/java` and `javac`, or both on `PATH`; Java 11 or newer) and Android SDK build-tools 30 or newer with `aapt2`, `zipalign` and `lib/apksigner.jar`. The newest installed build-tools under `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `~/Library/Android/sdk` (macOS) or `~/Android/Sdk` (Linux) are used, so set `ANDROID_HOME` and `JAVA_HOME` in the broker environment when jobs run as another account. Preflight reports `preflight_tool_java`, `preflight_tool_javac`, `preflight_tool_android_build_tools`, `preflight_tool_aapt2` or `preflight_tool_apksigner`.

A disposable VM installs its host's kit before every job. To speed this up, warm the pnpm store in the VM image by running `pnpm install --frozen-lockfile --prod` once in `packages/runner-kit` of a recent release and keeping the store; correctness never depends on the warm-up.

## Credential flow

Stored credentials keep their format, but the Actions Worker is the only place they are decrypted. The `authorize-sign` response (the grant) carries public material only, and every secret-dependent operation is a lease-authenticated call to the Worker:

| Platform | Grant (`credentials`)                                                                                                    | Remote operation                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Android  | `{ "chain": ["<base64 DER>", ...] }` (leaf first)                                                                        | `sign`: the Worker signs with the keystore key                                            |
| Windows  | `{ "tenant_id": "...", "client_id": "..." }`                                                                             | `azure-token`: the Worker exchanges the client secret for an Entra token                  |
| iOS      | `{ "chain": [...], "provisioning_profile": "<base64>", "extension_profiles"?: { "<extension bundle id>": "<base64>" } }` | Apple remote signing (see the Apple endpoints below)                                      |
| macOS    | `{ "chain": [...] }` (`{}` for `finalize` and `dmg_finalize`)                                                            | Apple remote signing and `notary`: the Worker signs the App Store Connect JWT and submits |

The client adds `remote` (`endpoint`, `jobToken`, `runId`, `leaseToken`) to the grant it hands to platform executors; it is the same lease credential the client uses for every other callback. Remote operations require a prior `authorize-sign` for the stage, the active lease and an unchanged approved profile. The Worker caches imported keys per isolate (keyed by owner, repository, profile revision, platform and credential update time), keeps them non-extractable, counts operations per run and kind in `actions_signing_remote_operations`, and refuses a kind after 4096 operations in one run.

Android and Apple credentials are PKCS#12 files parsed in the Worker (3DES/RC2 and PBES2 encryption, RSA and P-256/P-384 keys).

### Apple remote signing

Apple stages sign with `rcodesign sign` in its remote signing mode, with GitEdge as both the relay server and the signer:

1. The executor calls `apple-remote`. The Worker opens a session in the run's `AppleRemoteSigner` Durable Object, which generates an RSA-OAEP key pair for this session only (the private key is non-extractable and stays in memory) and returns `{ "url": "wss://<origin>/api/actions/runner/signing/apple-remote/<runId>/<token>", "publicKeyPem": "..." }`. The token is single use, because `rcodesign` cannot send authentication headers.
2. The executor runs `rcodesign sign --remote-public-key-pem-file <file> --remote-signing-url <url> ...`. `rcodesign` connects, creates a relay session and prints a session join string, which the executor posts to `apple-remote/join`.
3. The Durable Object decrypts the join string with the session key, checks that it names this relay URL and session, loads the profile's key with the Worker's credential loader and completes the key agreement. `rcodesign` then requests the certificate chain and sends each signature request over the encrypted channel; every signature is counted as an `apple-sign` operation.

Each socket upgrade, join and signature rechecks the run lease in D1, and a 30-second alarm closes the session once the lease ends, is cancelled or after one hour. Apple keys must be RSA or EC P-384: `rcodesign` 0.29 verifies every remote ECDSA signature as P-384, so a P-256 key fails with `apple_remote_signing_key_unsupported`.

macOS `sign` signs the bundle with `--for-notarization` (hardened runtime on every Mach-O, Apple timestamp). The bundle and nested `.app` bundles get the entitlements Electron's signing tool applies by default: the main bundle and plain helpers get `allow-jit` and the device and personal-information entitlements, and the `(Plugin)`, `(GPU)` and `(Renderer)` helpers get the Chromium helper sets. `dmg_sign` signs the disk image the same way. Both then zip (or take) the artifact, call `notary` with its SHA-256 and upload it to the returned S3 object with SigV4 from Node; the submission id goes into `verification.json` as before, the coordinator polls Apple and queues the `finalize` stage, and `finalize` staples with `xcrun stapler`, which needs no credentials.

`ios_sign` takes either an archive (`input_kind: xcarchive`, the source ZIP of a GitHub build) or an IPA uploaded by the owner (`input_kind: ipa`, see [Signing an IPA](#signing-an-ipa)). It copies the app into `Payload/`, embeds the granted provisioning profile and signs without a timestamp, as for development exports. An archive keeps its own entitlements plus `application-identifier`, `com.apple.developer.team-identifier` and `get-task-allow` from the profile; an IPA's existing signature belongs to another team, so it gets the profile's own entitlements with those three keys. The grant's leaf certificate must be the profile's development certificate. App extensions are the `.appex` bundles directly under the app's `PlugIns/` or `Extensions/`; any other nested `.app`, `.appex` or `.xpc` is rejected, and an IPA first drops its `Watch/` companion apps and `SC_Info/`. Extension bundle identifiers never block signing: one that starts with the app's original identifier keeps its suffix below the profile's `bundle_id` (`<bundle id><suffix>`), any other becomes `<bundle id>.<its last component>` (with `-2`, `-3` … on a clash), and the copied `Info.plist` is rewritten when the identifier changes; an IPA's app identifier is rewritten to `bundle_id` the same way. At most 32 extensions are signed. Version and build numbers of extensions are not compared. The executor then requests credentials with `authorize-sign` and the body `{ "operation": "ios_sign", "app_bundle"?, "bundles": [<mapped extension identifiers>] }` (`app_bundle` only for a derived upload profile, starting with `<bundle id>.`; each extension must start with the app identifier and a dot, `signing_bundles_invalid` otherwise), and the grant carries the app's profile plus `extension_profiles` for exactly those identifiers. Each extension gets its own embedded profile and entitlements, signed in the same `rcodesign` call with scoped `--entitlements-xml-file` settings, and verification repeats the profile, certificate and entitlement checks per extension. The IPA is zipped with `ditto` and verified as before; an uploaded IPA keeps its own version number.

## Approve a definition and credentials

Keep signing profiles in `.gitedge/signing/<name>.yml` within Runner. A profile pins a workflow path and commit from the same private repository, a platform, timeout and product/source policy. Approval reads that exact workflow from GitEdge and stores an immutable snapshot. Editing YAML does not authorize a new revision; approve it again explicitly.

Source policy identifies permitted GitHub repository IDs, workflow path, actor IDs, events and branch/tag names. GitHub is used to validate the source build; the workflow uploads its source archive directly to GitEdge.

Without `releaseTagPattern`, a source build must come from its repository's default branch. A release profile additionally checks its approved tag pattern, the exact `v<version>` tag and default-branch ancestry. All submissions require GitHub Actions OIDC proof for that source run. Grant the source job `id-token: write`; the CLI obtains a fresh identity with the Gateway origin as its audience. A caller integrating the client directly supplies `sourceIdentity`, or sets `GITEDGE_SOURCE_IDENTITY` for the CLI. Identity tokens are never part of the stored request.

Use the signing profile panel to approve a profile. A single GitHub personal access token (PAT) for the account Runner repository is saved once in the Access card (Services & signing), which lists the token with its GitHub account; every signing profile in the repository uses it to read source runs, it is encrypted with AAD `<owner>:<repository>:github-source`, it also serves every GitHub sync connection the account created and its billing usage reads, and it survives profile re-approval. See [Signing credentials](#signing-credentials) for the account and Android profile scopes.

## Signing credentials

The Runner repository stores one encrypted credential per account-wide kind. The **Signing credentials** card installs it through `POST /signing/credentials` with `{ "kind", "credentials" }`. Account credentials use the additional authenticated data `<owner>:<repository>:credential:<kind>`. The Actions Worker handles private keys, and the card exposes configuration status, timestamp and the approved profile’s public metadata. Changing credentials requires recent owner authentication.

| Kind                 | JSON                                                                   | Used by                                  |
| -------------------- | ---------------------------------------------------------------------- | ---------------------------------------- |
| `apple-development`  | `{ "certificate_p12", "certificate_password" }`                        | iOS signing and iOS profile provisioning |
| `apple-developer-id` | `{ "certificate_p12", "certificate_password" }`                        | macOS signing                            |
| `apple-connect`      | `{ "key_id", "issuer_id", "private_key" }` (App Store Connect API key) | macOS notarization and iOS provisioning  |
| `windows`            | `{ "tenant_id", "client_id", "client_secret" }`                        | Windows Artifact Signing                 |
| `android`            | `{ "keystore_p12", "store_password", "key_alias", "key_password" }`    | Android signing                          |

A profile resolves its platform's kinds: iOS `apple-development`, macOS `apple-developer-id` plus `apple-connect`, Windows `windows`, Android `android`. Apple kinds serve only profiles whose `teamId` equals the saved Apple team ID. A missing kind fails the grant. Removing a credential takes effect for the next signing request.

## Signing applications

A new app can apply for signing from its own GitHub workflow instead of a hand-written YAML profile. The application only proposes a profile: GitEdge verifies who is asking and builds a candidate from the application plus the account's Apple team settings, and the account owner approves it with one click in the signing panel (a human session with recent authentication). Approval is never automatic and is never possible with a token, job or agent credential. Applications cover `ios` and `macos` only.

### Who may apply

The saved GitHub source token (Access card) identifies the account on GitHub. An application is accepted only from a repository the account trusts:

- `own`: the repository's owner is the GitHub account of the saved source token.
- `authorized`: the repository is on the account's list of partner repositories, added by hand in the signing panel (`POST /signing/trusted-sources`, at most 64). GitEdge resolves the name with the source token and stores GitHub's numeric repository ID and canonical name.

Nothing else grants trust, not the token, the job, or the application body. A caller presents a Runner-repository token with `repo:write` or a job credential, plus the GitHub Actions OIDC token in `X-Run-Identity` (audience: the Gateway origin). GitEdge verifies the token and then checks with the source token that the claimed repository ID and owner ID match GitHub, that the run is the repository's default branch, still running, at the claimed commit and actor, and that its workflow is a file in `.github/workflows`. Applications are accepted from `push` and `workflow_dispatch` runs on the default branch, and the run's event must be listed in the application. Only the first attempt of a run is accepted: a re-run attempt is rejected, so after approval start a new run instead of re-running the old one. A bundle identifier (`ios.bundle_id`, `macos.bundle_id` or an entry of `bundles`) cannot be used when another active profile in the Runner repository, one that does not list this source repository, already uses it or is the prefix of it (`<other app bundle id>.`): the application is rejected with `signing_application_bundle_taken`, at apply time and again at approval. A profile name that already has an active profile can be replaced only by an application from the same source repository that created that profile (`signing_profile_name_taken` otherwise).

### The application file

```json
{
  "name": "notes",
  "platform": "ios",
  "artifactName": "notes-source",
  "events": ["push"],
  "maxArtifactBytes": 500000000,
  "ios": {
    "bundle_id": "com.example.notes",
    "architecture": "arm64",
    "max_unpacked_bytes": 2000000000
  },
  "bundles": [
    { "identifier": "com.example.notes", "name": "Notes", "capabilities": ["PUSH_NOTIFICATIONS"] },
    { "identifier": "com.example.notes.widget", "name": "Notes Widget", "capabilities": [] }
  ]
}
```

`name` becomes the profile name. `events` lists the events the source workflow may run on, each `push` or `workflow_dispatch` (events whose actor is not the repository's own, such as `pull_request_target` or `issue_comment`, are not accepted); `releaseTagPattern` (an anchored regular expression, requires `push`) makes it a release profile. `ios` or `macos` holds the recipe of the platform, the same fields as a YAML profile's `policy.project`. `bundles` (iOS only) lists the app's bundle identifiers: the app first, then extensions prefixed with `<app bundle id>.`, with the Apple capabilities each needs. Send it from the source workflow, which needs `id-token: write`:

```sh
node scripts/signing/request.mjs apply --origin "$GITEDGE_ORIGIN" --repository "$RUNNER_REPOSITORY_ID" --input application.json
```

The command prints the application as JSON and exits 0 when it is `approved`. It exits non-zero while the application is `pending` (waiting for the owner's approval in the signing panel) and when it was rejected. Sending the same application again returns the existing pending or approved one; a changed application replaces the pending one. A pending application can be replaced only by a new application from the same source repository; another repository gets `signing_profile_name_taken`. At most 8 applications per source repository and 32 per Runner repository wait.

### What approval does

Approval re-checks trust and the name rule against current data, loads the Apple team settings and builds the profile: the team ID, the workflow pinned in the team settings for the platform, the recipe and a source policy for the repository that applied (actor IDs from the verified run, the default branch, the declared events). The profile goes through the same approval as a YAML profile, so it is an immutable revision and replaces the previous revision of that name. The application is then provisioned (iOS) and its state becomes `approved`. The owner can instead reject a pending application.

### Apple team settings

The Apple team is configured once for the Runner repository:

- Settings (`POST /signing/apple-team`): the 10-character team ID and, for each platform, the signing workflow path, its exact blob ID and the timeout. Each workflow is read from the Runner repository and must be a valid single-job signing workflow.
- Provisioning profiles (`POST /signing/apple-team/profiles`): `{ "profiles": { "<bundle id>": "<base64>" } }`, at most 16 per call, for apps provisioned by hand.

iOS profiles are resolved for each grant: the stored profile of the app's bundle identifier and of every extension identifier the runner asked for. A profile that is missing, or stored from App Store Connect and expiring within a day, is provisioned on the spot when the `apple-connect` and `apple-development` credentials exist (registering the identifier, creating a development profile for the certificate and the team's enabled iOS devices, and storing it with `source: connect`); without the app's profile the grant fails, and an extension without a profile fails the run with `ios_profile_extension_profile_missing`. Removing a stored profile takes effect for the next signing request.

### Provisioning

For an iOS application that declares `bundles`, approval runs provisioning when the `apple-connect` and `apple-development` credentials exist. GitEdge registers each bundle identifier with its capabilities in the Apple Developer account, creates a development provisioning profile for the team's certificate and its enabled iOS devices and stores it (`source: connect`). The result is recorded on the application as `skipped` (with what is missing), `succeeded` or `failed` (with Apple's code); a failure never undoes the approval.

Apple has no public API for App Groups: create the group in the Apple Developer portal and assign it to the app identifiers there. Afterwards run the provision action again (`POST /signing/applications/:id/provision`, or the button in the signing panel) so the profiles are regenerated with the group. The action is available for an approved application whose profile revision is still active.

## Signing an IPA

The account owner can re-sign any IPA by choosing **Sign a file → IPA** in the signing panel, without a GitHub build. It needs the Apple team settings with an iOS workflow, the `apple-development` signing credential, and `apple-connect` (or a stored profile for the bundle identifier). Once these are set up, uploading the file is all it takes. The browser hashes the file and calls `POST /signing/ipa` with `{ "bundleId"?, "sourceDigest", "sourceSize" }` (at most 1,000,000,000 bytes) in a recent-auth owner session; tokens, jobs and agents cannot use it. GitEdge approves, as the owner's own action, an upload profile with the team workflow and no source repositories. Without `bundleId` it is the team's `ipa-auto` profile (`policy.upload: derived`, recipe `bundle_id` the team settings' `bundlePrefix`, required for this case: `signing_bundle_prefix_unconfigured`): the runner signs each IPA under its own bundle identifier with the first segment replaced by the prefix (with prefix `example`, `app.local.iPadn` becomes `example.local.iPadn` and its extension `app.local.iPadn.LiveActivity` becomes `example.local.iPadn.LiveActivity`; a single-segment identifier is appended to the prefix), sends that identifier as `app_bundle` with `authorize-sign`, and reports it as the verification's `bundle_id`. With `bundleId` it is `ipa-<bundle id slug>-<digest>` (`policy.upload: fixed`) for exactly that identifier. GitEdge then accepts a request with `sourceRepositoryId` and `sourceRunId` `upload`, the first 40 hex digits of the IPA digest as `sourceCommitOid` and version `0.0.0`. The upload, `complete`, status and `download` routes are the same as for a CLI submission. An upload profile never accepts `POST /signing/requests` (`source_upload_only`). The recipe's bundle identifier must not belong to another, non-upload profile (`signing_application_bundle_taken`), and applications cannot claim it either. The runner signs the IPA as described for `ios_sign`, rewriting the app to its target identifier and its extensions below it, and every identifier gets a development profile through App Store Connect when the grant is requested. The result is `signed.ipa` with `verification.json`; install it on a device registered in the team.

## Distribute an iOS app from a Mac

Give each app its own approved bundle ID and source workflow. Keep the original Xcode archive with its symbols. In **Code signing**, open **iOS distribution** on the successful workflow request while its result is available. Download its configuration, IPA and `gitedge-ios.sh`. The configuration identifies the app, Apple team, version and signed IPA digest. Each download uses the mode selected for that request.

On a Mac signed in to the matching team in Xcode, run `bash gitedge-ios.sh CONFIG.json APP.ipa ORIGINAL.xcarchive` with the downloaded files and the archive from the same build. The tool verifies the IPA signature, identity, version, build and executable UUIDs before Xcode manages distribution signing.

| Mode                | Result                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Development         | Omit the archive argument. Verify the existing GitEdge IPA for registered development devices.                                                 |
| Ad Hoc              | Export an IPA for registered devices using Xcode's release testing method.                                                                     |
| TestFlight internal | Save an archive in Organizer. Append `--upload` to send a TestFlight Internal Only build.                                                      |
| TestFlight external | Save an archive in Organizer. Append `--upload` for a build eligible for external testing. Manage beta review and groups in App Store Connect. |
| App Store           | Export a distribution-signed IPA locally. Upload and review submission are separate actions.                                                   |

Create the app record in App Store Connect before uploading. The upload does not invite testers or submit a build for review. Direct IPA uploads have no associated Xcode archive and remain development installs.

Use **View TestFlight** on a successful iOS workflow request to check the app's five most recent iOS builds, processing status, expiration and internal groups. This reads the app in the currently approved workflow profile with the account's App Store Connect team key. It remains available after the signed file expires. Refresh on demand.

For a ready, unexpired **Internal Only** build, **Prepare internal testing** requires recent authentication. It creates the private **GitEdge Internal** group if needed and verifies the assignment with Apple. Confirm distribution first when the group already has testers.

To withdraw a build from a private external group, open **View TestFlight**, choose **Remove build from group** beside that group, and confirm the app, build number and group name. GitEdge checks the assignment with Apple after removal. This leaves the group's testers and other builds in place.

### TestFlight testers

Open **Manage testers** on the approved iOS workflow profile or in **View TestFlight**. Select a private internal or external group for that app. The owner can invite by email, resend a pending invitation or remove a tester from this group. A group needs a testable iOS build to send invitations. The owner invitation and invitation code paths require existing App Store Connect access for internal testing. Groups with public links are excluded.

**Generate code** displays a single-use GitEdge invitation code once. Share the code and the link to `/testflight` separately. The tester enters the code and email on the page without a GitEdge account. Codes expire after 24 hours. Each group allows up to 20 outstanding codes. The owner can revoke unused codes. After an interrupted request, retry with the same email. Apple sends the TestFlight invitation.

An authorized product portal can request invitations to **GitEdge Internal** directly. Set `vars.actions.TESTFLIGHT_PORTALS` in the operator file to a JSON string mapping each bundle identifier to its Runner `repositoryId` and workflow `profile`. Bind the portal Worker to the Actions `TestFlightPortal` entrypoint with a fixed `bundleId` in its service binding props. The portal supplies the authenticated account subject and tier. The browser cannot select a repository, app or group.

For internal enrollment with [team invitations](https://developer.apple.com/documentation/appstoreconnectapi/user-invitations), set `teamAccess.role` to `MARKETING` and `teamAccess.eligibilityUrl` to the trusted product's HTTPS license check. Use a dedicated shared `TESTFLIGHT_ELIGIBILITY_KEY` secret on Actions and the product service. The check receives an authenticated POST with `subject` and `licenseId` and must return a JSON object with a boolean `active` field. Only single-email accounts may enroll. Pass `licenseId` with the apply action. The Apple team key needs permission to manage invitations and visible apps.

New members receive the [Marketing role](https://developer.apple.com/help/glossary/marketing/) for the selected app only. The registry checks pending invitations with backoff, verifies the matching account and license, then adds the tester to the internal group. Unbinding cancels a pending invitation or removes the managed group membership and app access. It preserves existing permissions. When the Apple account or invitation cannot be matched, check the original binding in App Store Connect before changing access.

For external distribution, set `externalGroup` in a bundle entry to the exact name of one private external group. This setting is mutually exclusive with `teamAccess`. The portal tries this group for a new enrollment when the internal group has no testable build, the group is unavailable or Apple rejects the tester as ineligible. The external group must have an approved, testable iOS build. Existing bindings stay in their original group. A single-email account must unbind before changing email. Removing a bound tester from that group in GitEdge releases the binding.

## Windows recipes

A Windows source ZIP holds `source.json` (`source_sha`, `version`, `bundle_id`, `architecture`) and an `app/` directory. The recipe in `policy.project.windows` decides what the signing host does with it:

- `installer: nsis` or `installer: squirrel` (with `product_name`, `electron_version`, `executable_name` and `portable`) signs an Electron application and builds its installer. The output is `product.exe`, plus `product-portable.exe` or the Squirrel `RELEASES` and `.nupkg` files.
- `installer: none` signs the files placed directly in `app/` and returns them under their own names. It accepts up to 64 `.exe`, `.dll`, `.node` or `.msix` files, without subdirectories. Use it for builds that package their own installer and sign each file through a sign command, such as Tauri. An MSIX package's manifest `Publisher` must equal the certificate subject.

```yaml
policy:
  project:
    windows:
      bundle_id: com.example.app
      architecture: x64
      max_unpacked_bytes: 2000000000
      installer: none
```

The signing host receives no client secret. The executor points the Artifact Signing module's managed-identity credential at the Worker through `IDENTITY_ENDPOINT` (the request's `azure-token` URL), `IDENTITY_HEADER` (the lease credential) and `AZURE_TENANT_ID`/`AZURE_CLIENT_ID`, and excludes the environment credential. Only the `https://codesigning.azure.net` resource is served.

Both recipes verify each signature with SignTool (`/pa`, all signatures, timestamp required) and check the signer subject against `policy.azure.subject`.

## Android profiles

An Android profile signs one release APK with an upload or app-signing key kept in GitEdge. The broker reports the tools `java` and `android-build-tools` when they work on the host, or, for a VM pool, when image verification finds them in the guest (set `JAVA_HOME` and `ANDROID_HOME` in the pool's `guest.environment`), and Android signing jobs require both plus Node.js (`need-tool-node`, `need-tool-java`, `need-tool-android-build-tools`); they run on any macOS or Linux runner that reports them. Hosted fallback runners use Linux. Labels from the pinned workflow are added as usual, so a workflow pinned for Android should not require `macOS`, `ARM64` or iOS-only tools unless the Android key must stay on that host.

```json
{
  "name": "application-android",
  "platform": "android",
  "timeoutMinutes": 30,
  "enabled": true,
  "workflowPath": ".github/workflows/signing.yml",
  "workflowOid": "0123456789abcdef0123456789abcdef01234567",
  "policy": {
    "stage": "android_sign",
    "project": {
      "id": "application-android",
      "enabled": true,
      "max_artifact_bytes": 500000000,
      "android": {
        "package_name": "com.example.app",
        "credential_scope": "profile",
        "certificate_sha256": "<64 lowercase hex characters>"
      }
    },
    "sourceRepositories": [ ... ]
  }
}
```

`certificate_sha256` pins the signing certificate: the SHA-256 digest of the DER certificate, as printed by `apksigner verify --print-certs` or by `keytool -list -v` without colons and in lowercase. Android policies cannot set `teamId` or `azure`.

The `android` signing credential is exactly `{ "keystore_p12": "<base64 PKCS12 keystore>", "store_password": "...", "key_alias": "...", "key_password": "..." }`. Passwords and the alias must be single lines.

Set `credential_scope` to `profile` when the app has a dedicated key. Approve the profile and select its own row in **Signing credentials**. Upload and removal requests for this row include `kind: "android"`, the profile name in `profile` and its full `revision`. GitEdge checks the certificate and binds the encrypted credential to that revision. A new approval with a different revision requires a new upload. A missing dedicated key fails signing. Profiles using `account` or omitting the field share the account Android key. Every Android grant checks the pinned certificate.

For a direct upload, open **Sign a file → APK**, select the approved profile, enter the version name and choose an unsigned release APK. The owner must authenticate recently. The file is limited to 1 GB and the approved profile limit, whichever is smaller. GitEdge checks its digest and passes the file to the Android executor. The executor rejects signed or debuggable inputs and reads the version code from the APK. Follow the request in the signing history.

The GitHub source ZIP holds exactly two root files: `unsigned.apk` (the unsigned release APK) and `source.json`:

```json
{
  "platform": "android",
  "package_name": "com.example.app",
  "version": "1.2.3",
  "version_code": 10203,
  "source_sha": "0123456789abcdef0123456789abcdef01234567"
}
```

The submission `version` must equal `source.json` `version` and the APK `versionName`; `version_code` must equal the APK `versionCode`; the package name must match the policy and the APK. The host checks the archive digest and layout, reads the APK with `aapt2 dump badging` (debuggable APKs are rejected), aligns with `zipalign` (16 KiB native libraries on build-tools 35 and later) and signs with `apksigner`. The executor verifies the APK at its declared minimum SDK and again from API 24 to cover both v2 and v3. Both checks require a single signer matching `certificate_sha256`. No key material reaches the host: the executor compiles `scripts/signing/android-remote/RemoteProvider.java` with `javac` into a private temporary directory and runs `apksigner` with a `GITEDGE` keystore backed by that provider, which fetches the certificate chain from `signer` and sends every signature to `sign`. Before signing, the executor checks that the grant's leaf certificate digest equals `certificate_sha256`. The provider configuration (endpoint and lease credential) is a mode-0600 file in the same directory and is removed afterwards. Signatures use SHA-1, SHA-256, SHA-384 or SHA-512 digests as `apksigner` selects for the APK. The output contains `signed.apk` and `verification.json` (`version_code`, `certificate_sha256`, `v1_verified`, `v2_verified`, `v3_verified` and the APK digest).

Failures are reported as `android_<phase>_<code>`, for example `android_source_source_binding`, `android_apk_metadata_apk_version`, `android_signature_verification_certificate_mismatch` or `android_tools_build_tools_unavailable`.

## Submit from a workflow

Use an exact-Runner-repository token with `repo:write` to submit and `repo:read` to poll/download, or a job credential bound to that Runner repository. A normal project's job credential cannot submit on behalf of the account Runner. Profile approval, credential installation and removal require a human browser session.

The request file contains source proof and a profile name:

```json
{
  "profile": "application-macos",
  "platform": "macos",
  "sourceRepositoryId": "123456",
  "sourceRunId": "234567",
  "sourceCommitOid": "0123456789abcdef0123456789abcdef01234567",
  "sourceDigest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "sourceSize": 123456,
  "version": "1.0.0"
}
```

The digest and size describe the complete source ZIP uploaded by the workflow. Use a repeatable idempotency key for the same submission.

Set `GITEDGE_SIGNING_TOKEN` through the workflow's secret store, then run:

```sh
node scripts/signing/request.mjs submit \
  --origin https://forge.example.com \
  --repository RUNNER_REPOSITORY_UUID \
  --input signing-request.json \
  --source source.zip \
  --idempotency-key build-artifact-request-001

node scripts/signing/request.mjs wait \
  --origin https://forge.example.com \
  --repository RUNNER_REPOSITORY_UUID \
  --request SIGNING_REQUEST_UUID \
  --timeout-minutes 60 \
  --output signed-output.zip
```

The client prints the request as JSON. Download validates the declared size and whole-archive SHA-256 before publishing the output file. The returned ZIP contains the platform output and its verification report. Verify each report's file digest when importing individual files into a release.

A failed stage can be retried from its run in the Actions UI or with the same request and failed run IDs:

```sh
node scripts/signing/request.mjs retry \
  --origin https://forge.example.com \
  --repository RUNNER_REPOSITORY_UUID \
  --request SIGNING_REQUEST_UUID \
  --run FAILED_RUN_UUID
```

Retry preserves the admitted source, request ID, previous successful stages and other platforms. It creates a fresh run and lease for only the failed stage after rechecking the original profile, source, retained input and notarization when applicable. Repeat the same command after an interrupted request to recover its reserved run. Expired requests, cancelled stages and revoked profiles cannot be retried. The release workflow can keep its original request IDs and publish after all required outputs are ready.

## Publish after signing

A `policy.sourceRepositories[]` entry may declare a `publish` block. When a request for that source repository reaches `succeeded` (intermediate macOS stages do not count), GitEdge dispatches one GitHub `workflow_dispatch` event on it:

```yaml
policy:
  sourceRepositories:
    - id: "123456789"
      fullName: example-org/example-app
      # workflowPath, artifactName, actorIds, events, refs ...
      publish:
        workflow: publish-shell.yml # file name under .github/workflows of that repository
        ref: main # branch or tag to dispatch on
        inputs: # optional: GitHub input name -> template
          build_run_id: sourceRunId
          commit: sourceCommitOid
```

Input values are never free text. Each is one of the fixed templates `sourceRunId`, `sourceCommitOid`, `version` or `requestId`, resolved from the submission. `publish` is part of `policy`, so adding or changing it changes the policy digest and revision: the owner must approve the profile again before it takes effect. A source repository without `publish` triggers nothing.

The dispatch uses the GitHub sync connection of the signing owner whose GitHub repository ID equals the entry's `id` and whose `owner/name` equals `fullName` (case-insensitive), and for whose GitEdge repository the owner is an administrator. The request path uses the connection's stored owner and name. It authenticates with the account's shared GitHub token, which needs Actions read and write permission on that repository. Without an enabled connection, or with a missing permission, the dispatch fails and the signing result is unaffected.

The Actions Worker records an outbox row per request (`actions_signing_publish_dispatches`: `pending`, `dispatched` or `failed`) when signing succeeds and attempts it immediately in the background. Retryable failures (network, 5xx, 429) are retried by the minute cron up to 6 attempts with a delay that starts at one minute and doubles. Permanent failures set `failed` at once; `last_error` holds the error code:

| Code                          | Cause                                                                                                    |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `github_connection_not_found` | No enabled connection of the signing owner (with repository admin access) matches the ID and name        |
| `github_dispatch_forbidden`   | GitHub answered 403: the token lacks Actions read and write permission                                   |
| `github_dispatch_not_found`   | GitHub answered 404: the token lacks Actions write permission, or the workflow file is absent on the ref |
| `github_dispatch_rejected`    | GitHub answered 422: unknown ref, workflow without `workflow_dispatch`, or an input it does not accept   |
| `github_dispatch_redirected`  | GitHub answered 3xx: the repository was renamed or moved; update the connection and the profile          |

Network errors, 5xx and 429 (`github_dispatch_unavailable`, `forge_unreachable`) are retried.

Delivery is at least once. A dispatch GitHub accepted can still be recorded as failed (for example when the response is lost), and a retry then dispatches again, so duplicates are possible. Declare an input mapped to `requestId` and use it in the workflow for deduplication or a `concurrency` group so a repeated dispatch does not publish twice.

## HTTP endpoints

All paths below are under `/api/actions` on the Gateway. Pass the private Runner's `repositoryId` query parameter.

| Method | Path                                       | Purpose                                                                                                                                                                                                                                                                                                                       |
| ------ | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/signing/profiles`                        | Read approved profile metadata                                                                                                                                                                                                                                                                                                |
| POST   | `/signing/profiles`                        | Approve `{ "name": "profile-name" }` from Runner                                                                                                                                                                                                                                                                              |
| GET    | `/signing/source-credential`               | Read `{ "configured": true, "updatedAt": 1700000000000, "login": "octocat" }` for the repository (`?repositoryId=`)                                                                                                                                                                                                           |
| POST   | `/signing/source-credential`               | Install the shared GitHub source-read token `{ "token": "..." }`; returns the same status. GitHub is asked for the token's account (`GET /user`) and its numeric ID and login are stored: 401 is rejected with `github_token_invalid`, other failures store the token with `login` null and learn the account on a later read |
| DELETE | `/signing/source-credential`               | Revoke the shared GitHub source-read token; returns the same status                                                                                                                                                                                                                                                           |
| GET    | `/signing/trusted-sources`                 | Read the account's own GitHub identity and the authorized partner repositories (`?repositoryId=`)                                                                                                                                                                                                                             |
| POST   | `/signing/trusted-sources`                 | Authorize a partner repository `{ "fullName": "owner/repo" }` (recent authentication); returns the list                                                                                                                                                                                                                       |
| DELETE | `/signing/trusted-sources`                 | Remove `{ "githubRepositoryId": "123" }` (recent authentication); returns the list                                                                                                                                                                                                                                            |
| GET    | `/signing/apple-team`                      | Read the Apple team settings and the stored provisioning profiles                                                                                                                                                                                                                                                             |
| GET    | `/signing/apple-team/testflight`           | Read the latest iOS builds for an approved workflow. Requires the account owner's browser session, `repositoryId` and `profile`.                                                                                                                                                                                              |
| POST   | `/signing/apple-team/testflight`           | Prepare a private internal group with `{ "appId", "buildId" }` for the same repository and profile. Requires recent authentication and explicit `notifyMembers: true` for a populated group.                                                                                                                                  |
| GET    | `/signing/apple-team/testflight/testers`   | List private groups, membership and masked invitation codes for the owner's `repositoryId`, `profile` and optional `groupId`.                                                                                                                                                                                                 |
| POST   | `/signing/apple-team/testflight/testers`   | Use `appId`, `groupId` and an action of `invite`, `resend`, `remove`, `create-code` or `revoke-code`. Requires recent authentication.                                                                                                                                                                                         |
| POST   | `/signing/testflight/redeem`               | Redeem a code with `code` and `email` from the invitation page.                                                                                                                                                                                                                                                               |
| POST   | `/signing/apple-team`                      | Save `{ "teamId", "bundlePrefix"?, "ios"?, "macos"? }` with each platform's `workflowPath`, `workflowOid` and `timeoutMinutes` (recent authentication); returns the status                                                                                                                                                    |
| GET    | `/signing/credentials`                     | Read account credentials and active Android profile rows with `kind`, optional `profile` metadata, `configured` and `updatedAt`.                                                                                                                                                                                              |
| POST   | `/signing/credentials`                     | Install `{ "kind", "credentials", "profile"?, "revision"? }` with recent owner authentication.                                                                                                                                                                                                                                |
| DELETE | `/signing/credentials`                     | Remove `{ "kind", "profile"?, "revision"? }` with recent owner authentication.                                                                                                                                                                                                                                                |
| POST   | `/signing/apple-team/profiles`             | Store `{ "profiles": { "<bundle id>": "<base64>" } }` (recent authentication); returns the status                                                                                                                                                                                                                             |
| DELETE | `/signing/apple-team/profiles`             | Remove `{ "bundleId": "..." }` (recent authentication); returns the status                                                                                                                                                                                                                                                    |
| POST   | `/signing/ipa`                             | Sign an uploaded IPA: `{ "bundleId"?, "sourceDigest", "sourceSize" }` (recent authentication, owner session only); returns `{ "request", "source" }` like a submission                                                                                                                                                        |
| POST   | `/signing/apk`                             | Submit `{ "profile", "revision", "version", "sourceDigest", "sourceSize" }` with recent owner authentication, then upload the APK with the returned multipart plan.                                                                                                                                                           |
| POST   | `/signing/applications`                    | Apply for signing with a Runner token or job credential and `X-Run-Identity`; returns `{ "application": { ... } }` (`202` new, `200` existing)                                                                                                                                                                                |
| GET    | `/signing/applications`                    | Read pending applications, then the 20 most recently decided                                                                                                                                                                                                                                                                  |
| POST   | `/signing/applications/:id/approve`        | Approve and provision a pending application (recent authentication, owner session only)                                                                                                                                                                                                                                       |
| POST   | `/signing/applications/:id/reject`         | Reject a pending application (owner session only)                                                                                                                                                                                                                                                                             |
| POST   | `/signing/applications/:id/provision`      | Provision the profiles of an approved iOS application again (recent authentication)                                                                                                                                                                                                                                           |
| POST   | `/signing/requests`                        | Submit source proof with `Idempotency-Key`                                                                                                                                                                                                                                                                                    |
| GET    | `/signing/requests/:id`                    | Read request state                                                                                                                                                                                                                                                                                                            |
| POST   | `/signing/requests/:id/retry`              | Retry only the failed stage with `{ "runId": "FAILED_RUN_UUID" }` or `{ "runId": null }`                                                                                                                                                                                                                                      |
| PUT    | `/signing/requests/:id/source/parts/:part` | Upload an authenticated 8 MiB source part                                                                                                                                                                                                                                                                                     |
| POST   | `/signing/requests/:id/source/complete`    | Verify the uploaded source and queue signing                                                                                                                                                                                                                                                                                  |
| GET    | `/signing/requests?sourceRunId=...`        | Find requests for an authorized source run                                                                                                                                                                                                                                                                                    |
| GET    | `/signing/requests/:id/download`           | Download the verified output ZIP with its report. Add `format=file` to retrieve the signed app.                                                                                                                                                                                                                               |
| GET    | `/signing/requests/:id/ios-distribution`   | Read the available iOS result’s team, bundle ID, version and IPA SHA-256 as the repository owner. Both routes require `repositoryId`.                                                                                                                                                                                         |

The runner endpoints below are under `/api/actions/runner/signing/requests/:id/` and use the same lease authentication and `authorize-sign` precondition. Responses use the usual `{ "data": ... }` envelope, except `azure-token`, which returns the bare managed-identity JSON.

| Method | Path                   | Purpose                                                                                                                                                                                                                                                                                |
| ------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `signer`               | `{ "keyType": "rsa"\|"ec-p256"\|"ec-p384", "chain": ["<base64 DER>"] }` (Android, iOS, macOS)                                                                                                                                                                                          |
| POST   | `sign`                 | Android: `{ "data": "<base64>", "hash": "SHA-256", "format": "der" }` returns `{ "signature": "<base64>" }`; `format` is `der` (default) or `raw` for ECDSA                                                                                                                            |
| GET    | `azure-token`          | Windows, App Service managed-identity protocol: `?api-version=2019-08-01&resource=https://codesigning.azure.net`, header `X-IDENTITY-HEADER: <jobToken>.<runId>.<leaseToken>`; returns `{ access_token, expires_on, resource, token_type }` with `expires_on` as a Unix-seconds string |
| POST   | `notary`               | macOS `sign` and `dmg_sign`: `{ "sha256": "<hex>", "submissionName": "..." }` returns `{ id, region, bucket, object, awsAccessKeyId, awsSecretAccessKey, awsSessionToken }`                                                                                                            |
| GET    | `notary/:submissionId` | macOS: `{ "status": "In Progress"\|"Accepted"\|"Invalid"\|"Rejected" }`                                                                                                                                                                                                                |
| POST   | `apple-remote`         | macOS `sign` and `dmg_sign`, iOS `ios_sign`: opens a remote signing session and returns `{ "url": "wss://...", "publicKeyPem": "..." }`                                                                                                                                                |
| POST   | `apple-remote/join`    | `{ "sessionJoinString": "<base64url>" }` from `rcodesign`; returns `{ "joined": true }`                                                                                                                                                                                                |

The runner failure callback `POST /runner/signing/requests/:id/fail` accepts an optional `reason` (`^[a-z0-9_]{1,64}$`, for example `preflight_dependency` or `preflight_python`) and `detail` (up to 300 characters; control characters are replaced by spaces). The account signing list returns them beside each request as `failure: { reason, detail }`, `null` unless the request failed; the request object itself is unchanged.

Runner callbacks require the registered runner credential or the job credential, and the matching native run lease. Signing profile approval and the task/lease authorization govern signing and credential access. Account-runner capacity, cancellation, history and repository admission limits apply to signing stages.

Signing requests have a six-day deadline. Source archives and unfinished uploads expire after 24 hours. Failed execution stages retain their inputs until that original deadline so they can be retried; success, cancellation, invalid source and rejected notarization remove inputs immediately. Signed output archives also expire 24 hours after the request succeeds, or can be released immediately after publication with the output delete endpoint. Request metadata remains in history; expired downloads return 410. Import verified outputs into release storage before their retention period ends.

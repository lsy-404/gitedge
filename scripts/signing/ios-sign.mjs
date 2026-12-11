import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { spawn } from "node:child_process";

import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import {
  IOS_MAX_EXTENSION_BUNDLES,
  iosGrantSchema,
  iosManifestSchema,
  iosSourceMetadataSchema,
  iosVerificationSchema,
} from "./contract.mjs";
import { validateIosProfile, validateSignedEntitlements } from "./ios-policy.mjs";
import { rcodesignSign } from "./apple-remote.mjs";
import { parseGrant } from "./remote.mjs";

let signingAbortSignal;

export function setSigningAbortSignal(signal) {
  signingAbortSignal = signal;
  signal?.addEventListener(
    "abort",
    () => {
      if (signingAbortSignal === signal) signingAbortSignal = undefined;
    },
    { once: true }
  );
}

const require = createRequire(import.meta.url);
const yauzl = require("yauzl");
class RunnerFailure extends Error {
  constructor(code) {
    super(`iOS signing operation failed: ${code}`);
    this.code = code;
  }
}

const iosFailurePhases = new Set([
  "input",
  "source",
  "archive_metadata",
  "profile",
  "profile_cms",
  "profile_signer",
  "profile_trust",
  "identity",
  "export",
  "signature_verification",
]);
const iosFailureCodes = new Set([
  "macos_host_required",
  "output_not_empty",
  "input_digest",
  "archive_layout",
  "ipa_layout",
  "archive_validation",
  "archive_too_large",
  "source_binding",
  "archive_app_path",
  "nested_bundle",
  "extension_bundle",
  "extension_profile_missing",
  "archive_metadata",
  "archive_executable",
  "archive_architecture",
  "archive_platform",
  "profile_signer",
  "signature_entitlements",
  "profile_certificate",
  "profile_invalid",
  "profile_team",
  "profile_uuid",
  "profile_expired",
  "profile_not_development",
  "profile_devices",
  "profile_app_prefix",
  "profile_bundle",
  "certificate_identity",
  "certificate_expired",
  "development_identity_unavailable",
  "native_command",
  "native_timeout",
  "python_runtime",
  "export_output",
  "output_archive",
  "export_bundle",
  "signature_bundle",
  "signature_verification",
  "signature_identity",
  "signature_profile",
  "remote_signing",
]);

export function safeIosFailure(phase, code) {
  if (!iosFailurePhases.has(phase) || !iosFailureCodes.has(code)) {
    return new RunnerFailure("ios_sign_failed");
  }
  const safeCode = `ios_${phase}_${code}`;
  return safeCode.length <= 64 ? new RunnerFailure(safeCode) : new RunnerFailure("ios_sign_failed");
}

function command(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const { timeout = 120_000, ...spawnOptions } = options;
    const child = spawn(file, args, {
      ...spawnOptions,
      signal: spawnOptions.signal ?? signingAbortSignal,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [],
      stderr = [];
    let total = 0,
      timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);
    for (const [stream, target] of [
      [child.stdout, stdout],
      [child.stderr, stderr],
    ])
      stream.on("data", (chunk) => {
        total += chunk.length;
        if (total > 4 * 1024 * 1024) child.kill();
        else target.push(chunk);
      });
    child.once("error", () => {
      clearTimeout(timer);
      reject(new RunnerFailure("native_command"));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new RunnerFailure("native_timeout"));
      else if (code === 0)
        resolve({
          stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString(),
        });
      else reject(new RunnerFailure("native_command"));
    });
  });
}

function zipEntries(file) {
  const options = {
    lazyEntries: true,
    strictFileNames: true,
    decodeStrings: true,
    autoClose: false,
  };
  return new Promise((resolve, reject) =>
    Buffer.isBuffer(file)
      ? yauzl.fromBuffer(file, options, (error, zip) => finish(error, zip, resolve, reject))
      : yauzl.open(file, options, (error, zip) => finish(error, zip, resolve, reject))
  );

  function finish(error, zip, resolve, reject) {
    if (error) return reject(error);
    const entries = [];
    zip.on("error", reject);
    zip.on("entry", (entry) => {
      entries.push(entry);
      zip.readEntry();
    });
    zip.on("end", () => resolve({ zip, entries }));
    zip.readEntry();
  }
}

function safeZipName(name) {
  return (
    typeof name === "string" &&
    name.length <= 1024 &&
    !/[\0-\x1f\x7f\\:]/.test(name) &&
    name === name.normalize("NFC") &&
    !name.startsWith("/") &&
    !/^[A-Za-z]:/.test(name) &&
    name
      .replace(/\/$/, "")
      .split("/")
      .every((part) => part && part !== "." && part !== "..")
  );
}

async function extractZip(
  file,
  destination,
  { maxBytes, exactFiles, exactRoot, allowedRoots, maxEntries = 100_000 }
) {
  const { zip, entries } = await zipEntries(file);
  try {
    if (!entries.length || entries.length > maxEntries) throw new RunnerFailure("archive_layout");
    let total = 0;
    const seen = new Set();
    const folded = new Set();
    const normalized = [];
    if (exactRoot && !entries.some((entry) => entry.fileName === `${exactRoot}/`))
      throw new RunnerFailure("archive_layout");
    for (const entry of entries) {
      const name = entry.fileName,
        directory = name.endsWith("/");
      const mode = entry.externalFileAttributes >>> 16;
      const type = mode & 0xf000;
      const normalizedName = name.normalize("NFC").toLocaleLowerCase("en-US");
      if (
        !safeZipName(name) ||
        seen.has(name) ||
        folded.has(normalizedName) ||
        entry.generalPurposeBitFlag & 1 ||
        (allowedRoots && !allowedRoots.includes(name.split("/")[0])) ||
        (type !== 0 && type !== 0x8000 && type !== 0x4000) ||
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0
      )
        throw new RunnerFailure("archive_validation");
      seen.add(name);
      folded.add(normalizedName);
      total += entry.uncompressedSize;
      if (!Number.isSafeInteger(total) || total > maxBytes)
        throw new RunnerFailure("archive_too_large");
      normalized.push({ entry, name, directory, mode });
    }
    if (
      (exactFiles &&
        (seen.size !== exactFiles.length || exactFiles.some((name) => !seen.has(name)))) ||
      (exactRoot && normalized.some(({ name }) => name.split("/")[0] !== exactRoot))
    )
      throw new RunnerFailure("archive_layout");
    for (const { entry, name, directory, mode } of normalized) {
      const target = path.resolve(destination, ...name.split("/"));
      const relative = path.relative(destination, target);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
        throw new RunnerFailure("archive_validation");
      if (directory) {
        await mkdir(target, { recursive: true, mode: 0o700 });
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const outputMode = safeFileMode(mode);
      let written = 0;
      const limiter = new Transform({
        transform(chunk, encoding, callback) {
          written += chunk.length;
          if (written > entry.uncompressedSize || written > maxBytes)
            callback(new RunnerFailure("archive_too_large"));
          else callback(null, chunk);
        },
      });
      await new Promise((resolve, reject) =>
        zip.openReadStream(entry, (error, stream) => {
          if (error) return reject(error);
          pipeline(stream, limiter, createWriteStream(target, { flags: "wx", mode: 0o600 })).then(
            resolve,
            reject
          );
        })
      );
      if (written !== entry.uncompressedSize) throw new RunnerFailure("archive_validation");
      await chmod(target, outputMode);
    }
    return total;
  } finally {
    zip.close();
  }
}

export async function extractIosArchiveZip(file, destination, maxBytes = 4_000_000_000) {
  return extractZip(file, destination, { maxBytes, exactRoot: "unsigned.xcarchive" });
}

export function safeFileMode(zipMode) {
  return 0o600 | (zipMode & 0o111 ? 0o100 : 0);
}

async function plist(file) {
  const python = process.env.PYTHON || "python3";
  const parser = [
    "import base64, datetime, json, plistlib, sys",
    "def encode(value):",
    '    if isinstance(value, bytes): return base64.b64encode(value).decode("ascii")',
    "    if isinstance(value, (datetime.datetime, datetime.date)): return value.isoformat()",
    "    if isinstance(value, dict): return {key: encode(item) for key, item in value.items()}",
    "    if isinstance(value, list): return [encode(item) for item in value]",
    "    return value",
    'with open(sys.argv[1], "rb") as source: print(json.dumps(encode(plistlib.load(source, aware_datetime=True)), separators=(",", ":")))',
  ].join("\n");
  const { stdout } = await command(python, ["-c", parser, file]);
  return JSON.parse(stdout);
}

async function fileDigest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function archiveMetadata(root, manifest, source, temp) {
  const rootEntries = await readdir(root, { withFileTypes: true });
  if (
    !rootEntries.some((entry) => entry.isFile() && entry.name === "Info.plist") ||
    !rootEntries.some((entry) => entry.isDirectory() && entry.name === "Products") ||
    rootEntries.some(
      (entry) =>
        !["Info.plist", "Products", "dSYMs", "BCSymbolMaps", "SwiftSupport"].includes(entry.name)
    )
  ) {
    throw new RunnerFailure("archive_layout");
  }
  const archiveInfo = await plist(path.join(root, "Info.plist"), temp);
  const relative = archiveInfo.ApplicationProperties?.ApplicationPath;
  if (typeof relative !== "string" || !/^Applications\/[^/]+\.app$/.test(relative))
    throw new RunnerFailure("archive_app_path");
  const products = await readdir(path.join(root, "Products"), { withFileTypes: true });
  if (products.length !== 1 || !products[0].isDirectory() || products[0].name !== "Applications")
    throw new RunnerFailure("archive_layout");
  const applications = await readdir(path.join(root, "Products", "Applications"), {
    withFileTypes: true,
  });
  if (
    applications.length !== 1 ||
    !applications[0].isDirectory() ||
    applications[0].name !== path.basename(relative)
  )
    throw new RunnerFailure("archive_app_path");
  const app = path.join(root, "Products", relative);
  const appInfo = await plist(path.join(app, "Info.plist"), temp);
  const build = appInfo.CFBundleVersion;
  if (
    archiveInfo.ApplicationProperties?.CFBundleIdentifier !== manifest.bundle_id ||
    archiveInfo.ApplicationProperties?.CFBundleShortVersionString !== manifest.version ||
    appInfo.CFBundleIdentifier !== manifest.bundle_id ||
    appInfo.CFBundleShortVersionString !== manifest.version ||
    typeof build !== "string" ||
    !/^\d+(?:\.\d+){0,2}$/.test(build) ||
    (archiveInfo.ApplicationProperties?.SigningIdentity &&
      archiveInfo.ApplicationProperties.SigningIdentity.includes("Developer ID"))
  ) {
    throw new RunnerFailure("archive_metadata");
  }
  if (
    source.version !== appInfo.CFBundleShortVersionString ||
    source.bundle_id !== appInfo.CFBundleIdentifier
  )
    throw new RunnerFailure("source_binding");
  await verifyBundleExecutable(app, appInfo, { ipa: false });
  const appBundleId = manifest.bundle_id;
  const extensions = await inspectExtensions(app, appInfo, appBundleId, temp, { ipa: false });
  return { app, originalBundleId: appInfo.CFBundleIdentifier, appBundleId, extensions };
}

/** Locates the single app of an extracted IPA and prepares it for re-signing. */
async function ipaMetadata(root, manifest, temp) {
  const payload = path.join(root, "Payload");
  const apps = (await readdir(payload, { withFileTypes: true }).catch(() => [])).filter(
    (entry) => entry.isDirectory() && entry.name.endsWith(".app")
  );
  const entries = (await readdir(payload).catch(() => [])).filter((name) => !name.startsWith("."));
  if (apps.length !== 1 || entries.length !== 1) throw new RunnerFailure("ipa_layout");
  const app = path.join(payload, apps[0].name);
  for (const name of ["Watch", "SC_Info"])
    await rm(path.join(app, name), { recursive: true, force: true });
  const appInfo = await plist(path.join(app, "Info.plist"), temp).catch(() => {
    throw new RunnerFailure("archive_metadata");
  });
  await verifyBundleExecutable(app, appInfo, { ipa: true });
  if (typeof appInfo.CFBundleIdentifier !== "string") throw new RunnerFailure("archive_metadata");
  const appBundleId = manifest.derive_bundle_id
    ? derivedBundleId(manifest.bundle_id, appInfo.CFBundleIdentifier)
    : manifest.bundle_id;
  const extensions = await inspectExtensions(app, appInfo, appBundleId, temp, { ipa: true });
  return { app, originalBundleId: appInfo.CFBundleIdentifier, appBundleId, extensions };
}

/** The original identifier with its first segment replaced by `prefix`; a single-segment identifier is appended. */
function derivedBundleId(prefix, original) {
  if (!bundleIdPattern.test(original)) throw new RunnerFailure("archive_metadata");
  const dot = original.indexOf(".");
  const bundleId = dot < 0 ? `${prefix}.${original}` : `${prefix}${original.slice(dot)}`;
  if (!bundleIdPattern.test(bundleId) || bundleId.length <= prefix.length + 1)
    throw new RunnerFailure("archive_metadata");
  return bundleId;
}

/** Maps every extension of the app onto the target application identifier. */
async function inspectExtensions(app, appInfo, appBundleId, temp, { ipa }) {
  const appId = appInfo.CFBundleIdentifier;
  if (typeof appId !== "string" || !bundleIdPattern.test(appId))
    throw new RunnerFailure("archive_metadata");
  const directories = await collectExtensionBundles(app);
  if (directories.length > IOS_MAX_EXTENSION_BUNDLES) throw new RunnerFailure("extension_bundle");
  const extensions = [];
  const taken = new Set();
  for (const directory of directories) {
    let extensionInfo;
    try {
      extensionInfo = await plist(path.join(app, directory, "Info.plist"), temp);
    } catch {
      throw new RunnerFailure("extension_bundle");
    }
    const originalBundleId = extensionInfo.CFBundleIdentifier;
    if (typeof originalBundleId !== "string") throw new RunnerFailure("extension_bundle");
    const bundleId = mapExtensionBundleId(originalBundleId, appId, appBundleId, taken);
    if (!bundleIdPattern.test(bundleId)) throw new RunnerFailure("extension_bundle");
    taken.add(bundleId.toLowerCase());
    await verifyBundleExecutable(path.join(app, directory), extensionInfo, { ipa });
    extensions.push({ directory, originalBundleId, bundleId });
  }
  return extensions;
}

/** Keeps the extension's suffix below the app when it has one, otherwise derives it from the last component. */
function mapExtensionBundleId(original, appId, targetAppId, taken) {
  let base;
  if (original.startsWith(`${appId}.`)) base = targetAppId + original.slice(appId.length);
  else {
    const leaf = original
      .split(".")
      .at(-1)
      .replace(/[^A-Za-z0-9-]/g, "-");
    if (!leaf) throw new RunnerFailure("extension_bundle");
    base = `${targetAppId}.${leaf}`;
  }
  let candidate = base;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

const ipaRoots = [
  "Payload",
  "SwiftSupport",
  "Symbols",
  "iTunesMetadata.plist",
  "iTunesArtwork",
  "META-INF",
  "WatchKitSupport",
  "WatchKitSupport2",
];
const bundleIdPattern = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/;
const nestedBundleSuffixes = [".app", ".appex", ".xpc"];

/** Returns the app's extension bundles (PlugIns and ExtensionKit Extensions) as paths relative to the app; any other nested bundle is rejected. */
async function collectExtensionBundles(app) {
  const extensionParents = [path.join(app, "PlugIns"), path.join(app, "Extensions")];
  const extensions = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const child = path.join(directory, entry.name);
      if (nestedBundleSuffixes.some((suffix) => entry.name.endsWith(suffix))) {
        if (!entry.name.endsWith(".appex") || !extensionParents.includes(directory))
          throw new RunnerFailure("nested_bundle");
        extensions.push(path.relative(app, child));
      }
      await walk(child);
    }
  }
  await walk(app);
  return extensions.sort();
}

async function verifyBundleExecutable(bundle, info, { ipa }) {
  const executable = path.join(bundle, info.CFBundleExecutable ?? "");
  if (!info.CFBundleExecutable || path.basename(executable) !== info.CFBundleExecutable)
    throw new RunnerFailure("archive_executable");
  const stat = await lstat(executable);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new RunnerFailure("archive_executable");
  const lipo = await command("/usr/bin/lipo", ["-archs", executable]);
  const archs = lipo.stdout.trim().split(/\s+/);
  if (ipa ? !archs.includes("arm64") : archs.join(",") !== "arm64")
    throw new RunnerFailure("archive_architecture");
  const buildInfo = await command("/usr/bin/xcrun", ["vtool", "-show-build", executable]);
  if (
    !/platform\s+IOS(?:\s|$)/m.test(buildInfo.stdout) ||
    /platform\s+IOSSIMULATOR(?:\s|$)/m.test(buildInfo.stdout)
  )
    throw new RunnerFailure("archive_platform");
}

async function profilePlist(file, temp, setPhase) {
  const signer = path.join(temp, `${randomBytes(8).toString("hex")}.pem`);
  const certificates = path.join(temp, `${randomBytes(8).toString("hex")}.certs.pem`);
  const intermediate = path.join(temp, `${randomBytes(8).toString("hex")}.intermediate.pem`);
  const payload = path.join(temp, `${randomBytes(8).toString("hex")}.payload`);
  setPhase?.("profile_cms");
  await command("/usr/bin/openssl", [
    "cms",
    "-verify",
    "-inform",
    "DER",
    "-in",
    file,
    "-noverify",
    "-certsout",
    certificates,
    "-signer",
    signer,
    "-out",
    payload,
  ]);
  setPhase?.("profile_signer");
  const signerPem = await readFile(signer, "utf8");
  if (!isExpectedProfileSignerCertificate(signerPem)) throw new RunnerFailure("profile_signer");
  setPhase?.("profile_trust");
  const intermediatePem = selectProfileSignerIntermediate(
    signerPem,
    await readFile(certificates, "utf8")
  );
  if (!intermediatePem) throw new RunnerFailure("profile_signer");
  await writeFile(intermediate, intermediatePem, { mode: 0o600, flag: "wx" });
  await command("/usr/bin/security", [
    "verify-cert",
    "-c",
    signer,
    "-c",
    intermediate,
    "-p",
    "basic",
  ]);
  setPhase?.("profile");
  return plist(payload);
}

async function signedEntitlements(app, temp) {
  const { stdout, stderr } = await command("/usr/bin/codesign", [
    "--display",
    "--entitlements",
    "-",
    "--xml",
    app,
  ]);
  const content = codesignEntitlementsXml(stdout, stderr);
  const output = path.join(temp, `${randomBytes(8).toString("hex")}.entitlements.plist`);
  await writeFile(output, content, { mode: 0o600, flag: "wx" });
  return plist(output);
}

export function codesignEntitlementsXml(stdout, stderr = "") {
  const start = stdout.indexOf("<?xml");
  const close = stdout.indexOf("</plist>", start);
  if (start < 0 || close < 0 || stdout.slice(close + "</plist>".length).trim())
    throw new RunnerFailure("signature_entitlements");
  void stderr;
  return stdout.slice(start, close + "</plist>".length);
}

function sameDistinguishedName(actual, expected) {
  return (
    actual &&
    typeof actual === "object" &&
    !Array.isArray(actual) &&
    Object.keys(actual).length === Object.keys(expected).length &&
    Object.entries(expected).every(
      ([key, value]) =>
        Object.hasOwn(actual, key) && typeof actual[key] === "string" && actual[key] === value
    )
  );
}

export function profileSignerNamesMatch(subject, issuer) {
  return (
    sameDistinguishedName(subject, {
      C: "US",
      O: "Apple Inc.",
      CN: "Apple iPhone OS Provisioning Profile Signing",
    }) &&
    sameDistinguishedName(issuer, {
      C: "US",
      O: "Apple Inc.",
      OU: "Certification Authority",
      CN: "Apple iPhone Certification Authority",
    })
  );
}

export function isExpectedProfileSignerCertificate(pem) {
  try {
    const { subject, issuer } = new X509Certificate(pem).toLegacyObject();
    return profileSignerNamesMatch(subject, issuer);
  } catch {
    return false;
  }
}

export function selectProfileSignerIntermediate(signerPem, certificateBundle) {
  try {
    const signer = new X509Certificate(signerPem);
    const certificatePattern = /-----BEGIN CERTIFICATE-----\s*[\s\S]*?-----END CERTIFICATE-----/g;
    const blocks = [...certificateBundle.matchAll(certificatePattern)].map((match) => match[0]);
    if (!blocks.length || certificateBundle.replace(certificatePattern, "").trim()) return null;
    const expectedSubject = {
      C: "US",
      O: "Apple Inc.",
      OU: "Certification Authority",
      CN: "Apple iPhone Certification Authority",
    };
    const intermediates = blocks
      .map((block) => new X509Certificate(block))
      .filter(
        (certificate) =>
          certificate.ca &&
          sameDistinguishedName(certificate.toLegacyObject().subject, expectedSubject)
      );
    if (intermediates.length !== 1) return null;
    const intermediate = intermediates[0];
    if (!signer.checkIssued(intermediate) || !signer.verify(intermediate.publicKey)) return null;
    return intermediate.toString();
  } catch {
    return null;
  }
}

export function codesignIdentityMatches(output, teamId) {
  if (typeof output !== "string" || typeof teamId !== "string") return false;
  const lines = output.split(/\r?\n/);
  return (
    lines.includes(`TeamIdentifier=${teamId}`) &&
    lines.some((line) => line.startsWith("Authority=Apple Development:"))
  );
}

async function writePlist(file, value) {
  const python = process.env.PYTHON || "python3";
  const source = `${file}.json`;
  await writeFile(source, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  await command(python, [
    "-c",
    "import json, plistlib, sys\nwith open(sys.argv[1]) as source, open(sys.argv[2], 'xb') as target: plistlib.dump(json.load(source), target)",
    source,
    file,
  ]);
}

async function setBundleIdentifier(file, bundleId) {
  const python = process.env.PYTHON || "python3";
  await command(python, [
    "-c",
    [
      "import plistlib, sys",
      "data = open(sys.argv[1], 'rb').read()",
      "fmt = plistlib.FMT_BINARY if data.startswith(b'bplist') else plistlib.FMT_XML",
      "value = plistlib.loads(data)",
      "value['CFBundleIdentifier'] = sys.argv[2]",
      "open(sys.argv[1], 'wb').write(plistlib.dumps(value, fmt=fmt))",
    ].join("\n"),
    file,
    bundleId,
  ]);
}

/**
 * Entitlements for a development signature: the profile's identity keys plus, for an archive, its own.
 * An IPA's existing signature belongs to another team, so only the profile's entitlements apply.
 */
async function developmentEntitlements(app, profile, { teamId, bundleId, ipa }, temp) {
  let entitlements = ipa ? { ...profile.Entitlements } : {};
  if (!ipa) {
    try {
      entitlements = await signedEntitlements(app, temp);
    } catch {
      // An unsigned archive carries no entitlements of its own.
    }
  }
  return {
    ...entitlements,
    "application-identifier": `${profile.ApplicationIdentifierPrefix[0]}.${bundleId}`,
    "com.apple.developer.team-identifier": teamId,
    "get-task-allow": true,
  };
}

async function verifySignedBundle(
  bundle,
  { bundleId, profileInfo, certificateSha1 },
  teamId,
  work
) {
  const embeddedProfile = await profilePlist(path.join(bundle, "embedded.mobileprovision"), work);
  const signedProfileInfo = validateIosProfile(embeddedProfile, {
    teamId,
    bundleId,
    certificateSha1,
  });
  if (
    signedProfileInfo.uuid !== profileInfo.uuid ||
    signedProfileInfo.expiration !== profileInfo.expiration
  )
    throw new RunnerFailure("signature_profile");
  const certDirectory = await mkdtemp(path.join(work, "signature-certs-"));
  await command("/usr/bin/codesign", ["-d", "--extract-certificates", bundle], {
    cwd: certDirectory,
  });
  const leafSha1 = createHash("sha1")
    .update(await readFile(path.join(certDirectory, "codesign0")))
    .digest("hex")
    .toUpperCase();
  if (leafSha1 !== certificateSha1) throw new RunnerFailure("signature_identity");
  validateSignedEntitlements(await signedEntitlements(bundle, work), embeddedProfile, {
    teamId,
    bundleId,
  });
}

async function runIos(manifestInput, artifactZip, outputDirectory, credentialInput) {
  const manifest = iosManifestSchema.parse(manifestInput);
  if (process.platform !== "darwin") throw new RunnerFailure("macos_host_required");
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  if ((await readdir(outputDirectory)).length) throw new RunnerFailure("output_not_empty");
  const work = await mkdtemp(path.join(os.tmpdir(), "ios-export-"));
  await chmod(work, 0o700);
  let phase = "input";
  try {
    const artifactStat = await lstat(artifactZip);
    if (
      !artifactStat.isFile() ||
      artifactStat.isSymbolicLink() ||
      artifactStat.size < 1 ||
      artifactStat.size > manifest.max_artifact_bytes ||
      `sha256:${await fileDigest(artifactZip)}` !== manifest.input_digest
    )
      throw new RunnerFailure("input_digest");
    const ipa = manifest.input_kind === "ipa";
    let info;
    if (ipa) {
      phase = "archive_metadata";
      const unpackedIpa = path.join(work, "ipa-input");
      await mkdir(unpackedIpa, { mode: 0o700 });
      await extractZip(artifactZip, unpackedIpa, {
        maxBytes: manifest.max_unpacked_bytes,
        allowedRoots: ipaRoots,
      });
      info = await ipaMetadata(unpackedIpa, manifest, work);
    } else {
      const outer = path.join(work, "outer");
      await mkdir(outer, { mode: 0o700 });
      await extractZip(artifactZip, outer, {
        maxBytes: manifest.max_artifact_bytes,
        exactFiles: ["unsigned.xcarchive.zip", "source.json"],
      });
      phase = "source";
      const source = iosSourceMetadataSchema.parse(
        JSON.parse(await readFile(path.join(outer, "source.json"), "utf8"))
      );
      if (
        source.platform !== "ios" ||
        source.architecture !== "arm64" ||
        source.bundle_id !== manifest.bundle_id ||
        source.version !== manifest.version ||
        source.source_sha !== manifest.source_sha
      )
        throw new RunnerFailure("source_binding");
      const archiveZip = path.join(outer, "unsigned.xcarchive.zip");
      const archive = path.join(work, "archive");
      await mkdir(archive, { mode: 0o700 });
      phase = "archive_metadata";
      const unpacked = await extractZip(archiveZip, archive, {
        maxBytes: manifest.max_unpacked_bytes,
        exactRoot: "unsigned.xcarchive",
      });
      if (unpacked > manifest.max_unpacked_bytes) throw new RunnerFailure("archive_too_large");
      const archiveRoot = path.join(archive, "unsigned.xcarchive");
      if (!(await lstat(archiveRoot)).isDirectory()) throw new RunnerFailure("archive_layout");
      info = await archiveMetadata(archiveRoot, manifest, source, work);
    }
    phase = "profile";
    const grantInput =
      typeof credentialInput === "function"
        ? await credentialInput({
            ...(manifest.derive_bundle_id && { app_bundle: info.appBundleId }),
            bundles: info.extensions.map((extension) => extension.bundleId),
          })
        : credentialInput;
    const grant = parseGrant(iosGrantSchema, grantInput);
    const profileFile = path.join(work, "development.mobileprovision");
    await writeFile(profileFile, Buffer.from(grant.provisioning_profile, "base64"), {
      mode: 0o600,
      flag: "wx",
    });
    const profile = await profilePlist(profileFile, work, (nextPhase) => {
      phase = nextPhase;
    });
    const expectedCertificate = profile.DeveloperCertificates?.[0];
    if (!expectedCertificate) throw new RunnerFailure("profile_certificate");
    const certBytes = Buffer.isBuffer(expectedCertificate)
      ? expectedCertificate
      : Buffer.from(expectedCertificate, "base64");
    const profileCertificateSha = createHash("sha1").update(certBytes).digest("hex").toUpperCase();
    const profileInfo = validateIosProfile(profile, {
      teamId: manifest.team_id,
      bundleId: info.appBundleId,
      certificateSha1: profileCertificateSha,
    });
    const extensionProfiles = [];
    for (const [index, extension] of info.extensions.entries()) {
      const encoded = grant.extension_profiles?.[extension.bundleId];
      if (!encoded) throw new RunnerFailure("extension_profile_missing");
      phase = "profile";
      const file = path.join(work, `extension-${index}.mobileprovision`);
      await writeFile(file, Buffer.from(encoded, "base64"), { mode: 0o600, flag: "wx" });
      const extensionProfile = await profilePlist(file, work, (nextPhase) => {
        phase = nextPhase;
      });
      const extensionInfo = validateIosProfile(extensionProfile, {
        teamId: manifest.team_id,
        bundleId: extension.bundleId,
        certificateSha1: profileCertificateSha,
      });
      extensionProfiles.push({
        ...extension,
        file,
        profile: extensionProfile,
        info: extensionInfo,
      });
    }
    phase = "identity";
    const signingCertificateSha = createHash("sha1")
      .update(Buffer.from(grant.chain[0], "base64"))
      .digest("hex")
      .toUpperCase();
    if (signingCertificateSha !== profileCertificateSha)
      throw new RunnerFailure("development_identity_unavailable");
    phase = "export";
    const exportPayload = path.join(work, "ipa", "Payload");
    await mkdir(exportPayload, { recursive: true, mode: 0o700 });
    const exportedApp = path.join(exportPayload, path.basename(info.app));
    await command("/usr/bin/ditto", [info.app, exportedApp]);
    if (info.originalBundleId !== info.appBundleId)
      await setBundleIdentifier(path.join(exportedApp, "Info.plist"), info.appBundleId);
    for (const extension of info.extensions)
      if (extension.originalBundleId !== extension.bundleId)
        await setBundleIdentifier(
          path.join(exportedApp, extension.directory, "Info.plist"),
          extension.bundleId
        );
    await writeFile(
      path.join(exportedApp, "embedded.mobileprovision"),
      await readFile(profileFile),
      { mode: 0o644 }
    );
    const entitlementsFile = path.join(work, "development.entitlements");
    await writePlist(
      entitlementsFile,
      await developmentEntitlements(
        info.app,
        profile,
        {
          teamId: manifest.team_id,
          bundleId: info.appBundleId,
          ipa,
        },
        work
      )
    );
    const scopedEntitlements = [];
    for (const [index, extension] of extensionProfiles.entries()) {
      await writeFile(
        path.join(exportedApp, extension.directory, "embedded.mobileprovision"),
        await readFile(extension.file),
        { mode: 0o644 }
      );
      const file = path.join(work, `extension-${index}.entitlements`);
      await writePlist(
        file,
        await developmentEntitlements(
          path.join(info.app, extension.directory),
          extension.profile,
          { teamId: manifest.team_id, bundleId: extension.bundleId, ipa },
          work
        )
      );
      scopedEntitlements.push("--entitlements-xml-file", `${extension.directory}:${file}`);
    }
    try {
      await rcodesignSign(
        grant.remote,
        [
          "--timestamp-url",
          "none",
          "--entitlements-xml-file",
          entitlementsFile,
          ...scopedEntitlements,
          exportedApp,
        ],
        { work, signal: signingAbortSignal, timeout: 10 * 60_000 }
      );
    } catch {
      throw new RunnerFailure("remote_signing");
    }
    const signedIpa = path.join(work, "signed.ipa");
    await command(
      "/usr/bin/ditto",
      ["-c", "-k", "--norsrc", "--noextattr", "--noacl", "--keepParent", exportPayload, signedIpa],
      {
        timeout: 10 * 60_000,
      }
    );
    const stat = await lstat(signedIpa);
    if (!stat.isFile() || stat.size > manifest.max_artifact_bytes)
      throw new RunnerFailure("output_archive");
    phase = "signature_verification";
    const signedExtract = path.join(work, "signed-ipa");
    await mkdir(signedExtract, { mode: 0o700 });
    await extractZip(signedIpa, signedExtract, {
      maxBytes: manifest.max_unpacked_bytes,
      allowedRoots: ["Payload", "SwiftSupport", "Symbols"],
      maxEntries: 100_000,
    });
    const payload = path.join(signedExtract, "Payload");
    const payloadEntries = await readdir(payload, { withFileTypes: true });
    const apps = payloadEntries.filter(
      (entry) => entry.isDirectory() && entry.name.endsWith(".app")
    );
    if (apps.length !== 1) throw new RunnerFailure("export_bundle");
    const signedApp = path.join(payload, apps[0].name);
    const signedInfo = await plist(path.join(signedApp, "Info.plist"), work);
    if (
      signedInfo.CFBundleIdentifier !== info.appBundleId ||
      (!ipa && signedInfo.CFBundleShortVersionString !== manifest.version)
    )
      throw new RunnerFailure("signature_bundle");
    await command("/usr/bin/codesign", [
      "--verify",
      "--deep",
      "--strict",
      "--verbose=2",
      signedApp,
    ]);
    const detail = await command("/usr/bin/codesign", ["-dv", "--verbose=4", signedApp]).catch(
      () => {
        throw new RunnerFailure("signature_verification");
      }
    );
    if (!codesignIdentityMatches(detail.stderr, manifest.team_id))
      throw new RunnerFailure("signature_identity");
    await verifySignedBundle(
      signedApp,
      { bundleId: info.appBundleId, profileInfo, certificateSha1: profileCertificateSha },
      manifest.team_id,
      work
    );
    for (const extension of extensionProfiles)
      await verifySignedBundle(
        path.join(signedApp, extension.directory),
        {
          bundleId: extension.bundleId,
          profileInfo: extension.info,
          certificateSha1: profileCertificateSha,
        },
        manifest.team_id,
        work
      );
    await import("node:fs/promises").then((fs) =>
      fs.copyFile(signedIpa, path.join(outputDirectory, "signed.ipa"))
    );
    const report = iosVerificationSchema.parse({
      schema_version: 1,
      request_id: manifest.request_id,
      generation: manifest.generation,
      stage: "ios_sign",
      input_digest: manifest.input_digest,
      recipe_sha: manifest.recipe_sha,
      policy_digest: manifest.policy_digest,
      source_sha: manifest.source_sha,
      version: manifest.version,
      architecture: "arm64",
      team_id: manifest.team_id,
      bundle_id: info.appBundleId,
      codesign_verified: true,
      identity_class: "Apple Development",
      certificate_expiration: profileInfo.certificateExpiration,
      profile_uuid: profileInfo.uuid,
      profile_expiration: profileInfo.expiration,
      profile_type: "development",
      authorized_device_count: profileInfo.deviceCount,
      files: [
        {
          path: "signed.ipa",
          size: stat.size,
          sha256: await fileDigest(path.join(outputDirectory, "signed.ipa")),
        },
      ],
    });
    await writeFile(
      path.join(outputDirectory, "verification.json"),
      `${JSON.stringify(report)}\n`,
      { mode: 0o600, flag: "wx" }
    );
    return report;
  } catch (error) {
    await rm(outputDirectory, { recursive: true, force: true });
    await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
    throw error instanceof RunnerFailure
      ? safeIosFailure(phase, error.code)
      : new RunnerFailure("ios_sign_failed");
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function executeIos(...args) {
  try {
    return await runIos(...args);
  } catch (error) {
    if (
      error instanceof RunnerFailure &&
      /^iOS signing operation failed: ios_[a-z_]+$/.test(error.message) &&
      error.code.length <= 64
    )
      throw error;
    if (error instanceof RunnerFailure) throw safeIosFailure("input", error.code);
    throw new RunnerFailure("ios_sign_failed");
  }
}
export function iosArchivePathIsValid(name) {
  return safeZipName(name) && name.split("/")[0] === "unsigned.xcarchive";
}

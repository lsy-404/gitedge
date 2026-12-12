import { spawn } from "node:child_process";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";

const helperPath = fileURLToPath(new URL("./linux-libvirt.py", import.meta.url));
const maxInputBytes = 8 * 1024 * 1024;
const maxOutputBytes = 64 * 1024;
const helperLineBytes = 12 * 1024 * 1024;
const helperOperationTimeoutMs = 20_000;
const createTimeoutMs = 180_000;

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0"))
    throw new TypeError(`${label} must be a non-empty string without NUL bytes.`);
  return value;
}

function guestPath(value, label) {
  requireString(value, label);
  if (!path.posix.isAbsolute(value) || value.split("/").includes(".."))
    throw new TypeError(`${label} must be an absolute guest path without parent traversal.`);
  return path.posix.normalize(value);
}

function validateConfig(config, context) {
  if (process.platform !== "linux")
    throw new Error("Linux VM execution is available only on Linux.");
  if (!config || typeof config !== "object") throw new TypeError("VM config is required.");
  if (!context || typeof context !== "object") throw new TypeError("VM context is required.");
  const uuid = requireString(context.id, "context.id").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid))
    throw new TypeError("context.id must be a UUID.");
  if (!path.isAbsolute(requireString(context.directory, "context.directory")))
    throw new TypeError("context.directory must be absolute.");
  if (!context.signal || typeof context.signal.addEventListener !== "function")
    throw new TypeError("context.signal must be an AbortSignal.");
  if (!path.isAbsolute(requireString(config.vmRoot, "config.vmRoot")))
    throw new TypeError("config.vmRoot must be absolute.");
  const vmRoot = path.resolve(config.vmRoot);
  const directory = path.resolve(context.directory);
  if (directory !== path.join(vmRoot, "runs", uuid))
    throw new TypeError("context.directory must match vmRoot/runs/<id>.");
  if (!path.isAbsolute(requireString(config.baseImage, "config.baseImage")))
    throw new TypeError("config.baseImage must be absolute.");
  if (!["x64", "arm64"].includes(config.arch))
    throw new TypeError("Unsupported guest architecture.");
  if (!["kvm", "tcg"].includes(config.acceleration))
    throw new TypeError("Unsupported guest acceleration.");
  if (config.arch === "x64" && config.acceleration !== "kvm")
    throw new TypeError("x64 guests require KVM acceleration.");
  if (!Number.isSafeInteger(config.cpus) || config.cpus < 1 || config.cpus > 512)
    throw new TypeError("config.cpus must be an integer from 1 to 512.");
  if (
    !Number.isSafeInteger(config.memoryMiB) ||
    config.memoryMiB < 256 ||
    config.memoryMiB > 1_048_576
  )
    throw new TypeError("config.memoryMiB must be an integer from 256 to 1048576.");
  let firmware;
  if (config.arch === "arm64") {
    if (!config.firmware || typeof config.firmware !== "object")
      throw new TypeError("ARM64 guests require config.firmware.");
    const code = requireString(config.firmware.code, "config.firmware.code");
    const varsTemplate = requireString(
      config.firmware.varsTemplate,
      "config.firmware.varsTemplate"
    );
    if (!path.isAbsolute(code) || !path.isAbsolute(varsTemplate))
      throw new TypeError("Firmware paths must be absolute host paths.");
    firmware = { code: path.resolve(code), varsTemplate: path.resolve(varsTemplate) };
  }
  requireString(config.networkName, "config.networkName");
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(config.networkName))
    throw new TypeError("config.networkName contains unsupported characters.");
  requireString(config.qemuUser, "config.qemuUser");
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(config.qemuUser))
    throw new TypeError("config.qemuUser is not a valid Linux account name.");
  requireString(config.guestRoot, "config.guestRoot");
  const root = guestPath(config.guestRoot, "config.guestRoot");
  const guestNode = guestPath(config.guestNode, "config.guestNode");
  if (guestNode === "/")
    throw new TypeError("config.guestNode must be an absolute guest executable path.");
  if (config.libvirtUri !== "qemu:///system")
    throw new TypeError("config.libvirtUri must be qemu:///system.");
  return {
    ...config,
    baseImage: path.resolve(config.baseImage),
    guestRoot: root,
    guestNode,
    ...(firmware ? { firmware } : {}),
    libvirtUri: config.libvirtUri,
    id: uuid,
    directory: path.resolve(context.directory),
    vmRoot,
  };
}

function ownerMarker(config) {
  const {
    baseImage,
    arch,
    acceleration,
    cpus,
    memoryMiB,
    networkName,
    qemuUser,
    guestRoot,
    guestNode,
    firmware,
  } = config;
  return {
    version: 1,
    driver: "linux",
    id: config.id,
    name: `ge-${config.id}`,
    machine: {
      baseImage,
      arch,
      acceleration,
      cpus,
      memoryMiB,
      networkName,
      qemuUser,
      guestRoot,
      guestNode,
      ...(firmware ? { firmware } : {}),
    },
  };
}

async function validateRunDirectory(directory, { recovering = false } = {}) {
  const details = await lstat(directory);
  const allowedGroupMode = recovering ? 0o010 : 0;
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    details.uid !== process.getuid() ||
    (details.mode & 0o077) !== allowedGroupMode ||
    (await realpath(directory)) !== path.resolve(directory)
  )
    throw new Error("The Linux VM run directory is not private to the broker.");
}

function abortError() {
  return new DOMException("Runner VM operation was aborted.", "AbortError");
}

class LibvirtHelper {
  constructor() {
    this.child = spawn("python3", [helperPath], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.lines.on("line", (line) => this.receive(line));
    this.child.once("error", () => this.failAll(new Error("Could not start the libvirt helper.")));
    this.exited = new Promise((resolve) => {
      this.child.once("close", () => {
        this.failAll(new Error("The libvirt helper stopped."));
        resolve();
      });
    });
  }

  receive(line) {
    if (Buffer.byteLength(line) > helperLineBytes) {
      this.stop();
      return this.failAll(new Error("The libvirt helper response exceeded its limit."));
    }
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      this.stop();
      return this.failAll(new Error("The libvirt helper returned invalid JSON."));
    }
    const pending = this.pending.get(response?.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(response.id);
    if (response.ok === true) pending.resolve(response.result);
    else
      pending.reject(
        new Error(`Runner VM operation failed: ${response.error ?? "unknown error"}.`)
      );
  }

  request(op, data = {}, timeoutMs = helperOperationTimeoutMs) {
    if (this.closed) return Promise.reject(new Error("Runner VM has been disposed."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.stop();
        reject(new Error("Runner VM helper operation timed out."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ id, op, ...data })}\n`, (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("Could not send a request to the libvirt helper."));
      });
    });
  }

  failAll(error) {
    if (this.closed) return;
    this.closed = true;
    this.lines.close();
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
  }

  async stop(signal = "SIGTERM") {
    if (!this.child.stdin.destroyed && !this.child.stdin.writableEnded) this.child.stdin.end();
    if (this.child.exitCode === null) this.child.kill(signal);
    this.failAll(new Error("The libvirt helper stopped."));
    let timer;
    const stopped = await Promise.race([
      this.exited.then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), 45_000);
      }),
    ]);
    clearTimeout(timer);
    if (!stopped) {
      this.child.kill("SIGKILL");
      await this.exited;
    }
  }
}

export async function createLinuxVm(config, context) {
  const parsed = validateConfig(config, context);
  if (context.signal.aborted) throw abortError();
  const guestAgentSource = await readFile(new URL("./guest.mjs", import.meta.url));
  if (context.signal.aborted) throw abortError();
  await validateRunDirectory(parsed.directory);
  const ownerPath = path.join(parsed.directory, "owner.json");
  const ownerData = JSON.stringify(ownerMarker(parsed));
  if (Buffer.byteLength(ownerData) > 8192)
    throw new RangeError("Linux VM ownership metadata exceeds its size limit.");
  await writeFile(ownerPath, ownerData, {
    flag: "wx",
    mode: 0o600,
  });
  const helper = new LibvirtHelper();
  let created = false;
  let disposing;
  const abortWhileCreating = () => helper.stop();
  context.signal.addEventListener("abort", abortWhileCreating, { once: true });
  try {
    if (context.signal.aborted) throw abortError();
    const createdVm = await helper.request("create", { config: parsed }, createTimeoutMs);
    created = true;
    if (context.signal.aborted) throw abortError();
    const guestAgentPath = path.posix.join(parsed.guestRoot, "agent.mjs");
    await helper.request(
      "writeFile",
      { path: guestAgentPath, content: guestAgentSource.toString("base64") },
      20_000
    );
    context.signal.removeEventListener("abort", abortWhileCreating);
    if (context.signal.aborted) throw abortError();

    const ensureOpen = () => {
      if (context.signal.aborted) throw abortError();
      if (disposing) throw new Error("Runner VM has been disposed.");
    };
    const ensureGuestPath = (value, label) => {
      const normalized = guestPath(value, label);
      if (
        normalized !== parsed.guestRoot &&
        parsed.guestRoot !== "/" &&
        !normalized.startsWith(`${parsed.guestRoot}/`)
      )
        throw new TypeError(`${label} must stay under config.guestRoot.`);
      return normalized;
    };

    const vm = {
      name: createdVm.name,
      guestRoot: parsed.guestRoot,
      async mkdir(absoluteGuestPath) {
        ensureOpen();
        const target = ensureGuestPath(absoluteGuestPath, "guest path");
        await helper.request("mkdir", { path: target });
      },
      async writeFile(absoluteGuestPath, bytes) {
        ensureOpen();
        const target = ensureGuestPath(absoluteGuestPath, "guest path");
        if (!(bytes instanceof Uint8Array)) throw new TypeError("file content must be Uint8Array.");
        if (bytes.byteLength > maxInputBytes) throw new RangeError("Guest file exceeds 8 MiB.");
        await helper.request(
          "writeFile",
          { path: target, content: Buffer.from(bytes).toString("base64") },
          20_000 + Math.ceil(bytes.byteLength / (1024 * 1024)) * 10_000
        );
      },
      async readFile(absoluteGuestPath, { maxBytes = 65_536 } = {}) {
        ensureOpen();
        const target = ensureGuestPath(absoluteGuestPath, "guest path");
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > maxInputBytes)
          throw new RangeError("maxBytes must be an integer from 0 to 8388608.");
        const content = await helper.request(
          "readFile",
          { path: target, maxBytes },
          20_000 + Math.ceil(maxBytes / (1024 * 1024)) * 10_000
        );
        const bytes = Buffer.from(content, "base64");
        if (bytes.byteLength > maxBytes) throw new Error("Guest file exceeded its read limit.");
        return Uint8Array.from(bytes);
      },
      async start({ command, args, cwd, env, input }) {
        ensureOpen();
        requireString(command, "command");
        if (!path.posix.isAbsolute(command))
          throw new TypeError("command must be an absolute guest program path.");
        if (
          !Array.isArray(args) ||
          args.some((value) => typeof value !== "string" || value.includes("\0"))
        )
          throw new TypeError("args must contain strings without NUL bytes.");
        const workingDirectory = ensureGuestPath(cwd, "cwd");
        if (!env || typeof env !== "object" || Array.isArray(env))
          throw new TypeError("env must be a string record.");
        const entries = Object.entries(env);
        if (
          entries.some(
            ([key, value]) =>
              !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
              typeof value !== "string" ||
              value.includes("\0")
          )
        )
          throw new TypeError("env must contain valid variable names and string values.");
        if (!(input instanceof Uint8Array) || input.byteLength > maxInputBytes)
          throw new RangeError("input must be a Uint8Array no larger than 8 MiB.");
        const execution = {
          command,
          args,
          cwd: workingDirectory,
          env,
          input: Buffer.from(input).toString("base64"),
        };
        if (Buffer.byteLength(JSON.stringify(execution)) > 12 * 1024 * 1024)
          throw new RangeError("Guest command metadata exceeds 12 MiB.");
        const processId = await helper.request("start", execution, 60_000);
        let running = true;
        const done = (async () => {
          try {
            while (true) {
              ensureOpen();
              const status = await helper.request("execStatus", { pid: processId });
              if (!status.exited) {
                await new Promise((resolve) => setTimeout(resolve, 250));
                continue;
              }
              const stdout = Buffer.from(status.stdout, "base64");
              const stderr = Buffer.from(status.stderr, "base64");
              if (stdout.byteLength > maxOutputBytes || stderr.byteLength > maxOutputBytes)
                throw new Error("Guest process output exceeded its limit.");
              return {
                code: Number.isInteger(status.exitcode)
                  ? status.exitcode
                  : 128 + (status.signal ?? 0),
                stdout: Uint8Array.from(stdout),
                stderr: Uint8Array.from(stderr),
                stdoutTruncated: status.stdoutTruncated === true,
                stderrTruncated: status.stderrTruncated === true,
              };
            }
          } finally {
            running = false;
          }
        })();
        return {
          done,
          get running() {
            return running;
          },
        };
      },
      async dispose() {
        if (!disposing) {
          context.signal.removeEventListener("abort", disposeOnAbort);
          disposing = (async () => {
            try {
              await helper.request("dispose", {}, 30_000);
              await helper.exited;
            } catch (error) {
              await helper.stop();
              throw error;
            }
          })();
        }
        await disposing;
      },
    };
    const disposeOnAbort = () => {
      void vm.dispose().catch(() => {});
    };
    context.signal.addEventListener("abort", disposeOnAbort, { once: true });
    if (context.signal.aborted) {
      await vm.dispose();
      throw abortError();
    }
    return vm;
  } catch (error) {
    context.signal.removeEventListener("abort", abortWhileCreating);
    if (!created) await helper.stop();
    else {
      await helper.request("dispose", {}, 30_000).catch(() => helper.stop());
      await helper.exited;
    }
    if (context.signal.aborted) throw abortError();
    throw error;
  }
}

export async function recoverLinuxVm(machine, { id, directory }) {
  const parsed = validateConfig(machine, {
    id,
    directory,
    signal: new AbortController().signal,
  });
  await validateRunDirectory(parsed.directory, { recovering: true });
  const helper = new LibvirtHelper();
  try {
    return await helper.request("recover", { config: parsed }, 90_000);
  } catch (error) {
    await helper.stop();
    throw error;
  } finally {
    await helper.exited;
  }
}

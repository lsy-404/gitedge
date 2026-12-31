# iOS builds on ARM64 Linux runners

`scripts/apple-build` installs a local service that compiles iOS apps on an ARM64 Linux runner. It uses a pinned [iDroid](https://github.com/tiann/iDroid) kernel, a macOS 27.2.1 root and Xcode 27.3. Signing, notarization and Simulator tests stay on macOS.

A GitHub job shares its account with the broker, so the toolchain does not run inside the job. The job sends a tar to `/run/apple-build.sock`; a root-owned systemd unit runs it in a disposable container:

- no network; the only mounts are an empty output directory and a discarded overlay of the prepared system
- a separate unprivileged UID range, the default seccomp and AppArmor profiles, 3 CPUs, 16 GiB of memory, 4000 processes and a one-hour limit
- one build at a time; later connections wait
- the container and its files are deleted when the build ends or the client disconnects

Runner and signing credentials must not be part of the tar. Submit the packaged app to GitEdge from the job after `apple-build` returns.

## Install

The system needs about 65 GiB of free disk while it is prepared. It is then stored as one compressed SquashFS image, `/var/lib/apple-build/system.squashfs`, which each build mounts read-only. Run this from the repository root on the runner host:

```sh
sudo bash scripts/apple-build/install.sh --prepare-system
```

Without `--prepare-system` the command updates only the service, the client and the container entry scripts. Do not add `no-new-privileges` to the container: with AppArmor it stops the guest kernel from replacing multithreaded processes, and `swiftc` aborts.

The versions are constants in `prepare-system.sh`. iDroid changes several times a day and some commits do not start, so build both apps with a new commit before keeping it.

## Use

```sh
/usr/local/bin/apple-build OUTPUT_DIR -C JOB_DIR build.sh SOURCE...
```

The arguments after `OUTPUT_DIR` go to `tar`. The container unpacks the files into `/work`, runs `/work/build.sh` on Linux and returns `/work/out`. `guest TIMEOUT_SECONDS SCRIPT [ARG...]` runs a script inside macOS, where `/work` is the same directory. Compile Rust on Linux with the iPhoneOS SDK under `/Applications/Xcode.app`; it is several times slower in the guest.

Fetch every dependency before calling `apple-build`. For SwiftPM, `/usr/local/lib/apple-build/prepare-swiftpm.py` fills a `SourcePackages` directory from `Package.resolved`.

A job selects the host with `runs-on: [self-hosted, linux, arm64, need-mem-12g]`.

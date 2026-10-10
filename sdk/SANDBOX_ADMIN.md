# Optional Docker plugin sandbox

Phase 7 adds `runtime: "sandbox"` (the earlier `container` spelling is an alias). Docker is optional for ABS. Keep `ALLOW_PLUGINS` unset for normal operation without plugins. Neither Docker discovery nor sandbox startup runs when plugins are globally disabled.

## Prerequisites and setup

Use a maintained Linux Docker Engine with cgroup v2 and enforced memory/swap, CPU and PID limits, and default seccomp enabled. The ABS service needs the Docker CLI on PATH and access to an administrator-controlled daemon. A reviewed SDK v1 worker image must already exist locally. ABS never pulls or builds images automatically and never installs remote plugin dependencies.

Build the small image from the repository root:

```sh
docker build --network=none -f sandbox/Dockerfile -t abs-plugin-sandbox:local .
docker image inspect abs-plugin-sandbox:local --format '{{.Id}}'
```

The Dockerfile pins the base Node image digest. Verify that the image matches the daemon architecture; use `--build-arg NODE_IMAGE=node@sha256:<reviewed-digest>` to select another maintained Node 24 Alpine base when needed. The current real-container validation used Linux amd64. Review/update this base regularly, rebuild, test, and approve the resulting immutable image ID. The build may require an explicit administrator image download if the pinned base is not cached; enabling a plugin never downloads it. Image contents must contain no secrets, credentials, additional volumes, or service configuration. No npm install runs inside the image.

Set these on the ABS service and restart it:

```sh
ALLOW_PLUGINS=1
ABS_PLUGIN_SANDBOX=1
ABS_PLUGIN_SANDBOX_IMAGE=sha256:<64-character-local-image-ID>
```

For a deployment that requires sandboxing for every SDK plugin, also set `ABS_PLUGIN_RUNTIME=sandbox`. Legacy plugins cannot run under this policy. Otherwise trusted runtimes remain available for explicitly reviewed plugins. A plugin that declares `sandbox` or `container` can never be downgraded by `ABS_PLUGIN_RUNTIME=process` or `in-process`.

The Plugins settings page reports availability. Upload a local ZIP, inspect its manifest and permission descriptions, approve execution and each permission, then enable it separately. New permissions are unchecked during updates. Changing an installed package's runtime invalidates its previous approval; install a reviewed update. Sandbox availability is checked during installation and again during activation. Missing daemon, missing image, unsupported kernel controls, failed recovery or failed runtime verification refuses execution; there is no fallback.

## Limits

| Setting | Default | Accepted range |
| --- | --- | --- |
| `ABS_PLUGIN_SANDBOX_MEMORY_MB` | 256 | 128–1024 |
| `ABS_PLUGIN_SANDBOX_CPU_PERCENT` | 50 | 10–200; 100 is one core |
| `ABS_PLUGIN_SANDBOX_PIDS` | 64 | 32–256; includes Node threads |
| `ABS_PLUGIN_SANDBOX_TMP_MB` | 16 | 1–64 |
| `ABS_PLUGIN_SANDBOX_MAX_PLUGINS` | 8 | 1–32 concurrent runtimes, including startup |
| `ABS_PLUGIN_EXECUTION_TIMEOUT_MS` | 10000 | 100–60000 |

Choose limits and the concurrent-plugin budget to leave sufficient memory and CPU for ABS and the host. Memory includes native buffers and the container's tmpfs. Swap is disabled; V8 heap is capped at 128 MiB. File descriptors are capped at 128 and core dumps are disabled. Root filesystem, code and worker are read-only. `/tmp` is a private bounded tmpfs with `noexec,nosuid,nodev`. Persistent plugin data uses the SDK's scoped storage/config APIs on the ABS side. No host storage, media, database, credentials, container sockets or other plugin directories are mounted.

All capabilities are dropped, identity is UID/GID 65532, no-new-privileges and default seccomp are required. PID, IPC, network and cgroup namespaces are private. Network mode is `none`: only the container's loopback exists; internet, LAN, ABS HTTP and Docker network access are unavailable. SDK requests use authenticated private stdin/stdout, not network sockets. There is no outbound-network permission or proxy in SDK v1.

Each plugin has a separate container and private package image layer. Package files are copied into a stopped staging container; staging never runs code. ABS then commits that layer and creates a new container with verified restrictions. The trusted worker checks effective kernel restrictions before loading the plugin. No writable staging container ever executes plugin code.

## Lifecycle and recovery

Enable/config/actions/disabling use the same SDK and UI as the subprocess backend. Host-owned jobs/listeners and plugin disposers are cleaned up before forced container removal. Timeouts terminate the entire container, including descendants. ABS owns bounded exponential restart supervision; Docker restart policy is `no`. Updates, rollback and removal use Phase 6's existing approval/transaction workflow.

Containers and private images have `org.audiobookshelf.plugin-owner` labels derived from the absolute ABS metadata root. Startup with the sandbox configured removes only that owner's orphan containers/images before enabling plugins. Use one ABS writer per metadata root and a stable metadata path; changing it requires manually cleaning the old owner's artifacts. If ABS is killed or the daemon is unreachable, containers may survive until startup recovery. An administrator can inspect and remove labeled artifacts; do not remove another ABS installation's resources. Normal shutdown removes runtime containers, image layers and host staging snapshots. If recovery fails, sandbox execution stays blocked until successful recovery at restart; ordinary ABS and trusted plugins can still run.

## Platform compatibility and security limits

| ABS installation | Sandbox support |
| --- | --- |
| Native Linux | Linux Docker Engine with the verified prerequisites |
| Native Windows/macOS | Docker Desktop or another administrator-configured Linux daemon with cgroup v2; CLI must be available to the ABS service |
| Windows containers | Refused; Linux kernel controls required |
| ABS in Docker | Requires explicitly provisioned daemon access and CLI for the ABS controller; plugin containers receive neither |
| Packaged ABS binaries | Sandbox launches the reviewed image, not the ABS executable; external CLI/daemon/image still required |
| No Docker or unsupported host | Normal ABS and existing trusted runtimes work; sandbox execution refused |

The package snapshot uses Docker copy/commit rather than host-path mounts, avoiding Windows/macOS path translation and nested-container mount problems. Native Windows/macOS Docker Desktop and packaged binaries have not been exercised in the current Linux test run; validate them before deployment. Podman is not a supported backend in this phase.

Access to a rootful Docker daemon is powerful host authority. Do not expose its API to plugins or the public network. Adding daemon access to ABS itself increases the controller's privileges. Prefer a dedicated administrator-controlled daemon/host; a constrained external sandbox controller is a future improvement. ABS does not automatically mount a Docker socket into itself. Docker Desktop's VM and rootless Docker differ from native Linux; hosts without the verified cgroup controls fail closed. Default seccomp is required; AppArmor/SELinux and user-namespace remapping are additional administrator hardening, not requirements verified by this implementation.

Containers share a Linux kernel. This boundary is stronger than same-user subprocesses, but cannot guarantee protection against kernel/runtime escapes, daemon compromise, every denial of service, or malicious authorized SDK mutations. Granted metadata writes can alter library metadata. Rollback cannot undo every external or previously committed SDK side effect. Approval is still mandatory. Keep the OS, Docker, image and ABS patched. No registry, remote installation or automatic update feature is included.

See [developer compatibility](SANDBOX_COMPATIBILITY.md), [threat model](ISOLATION_THREAT_MODEL.md), and Docker's [runtime controls](https://docs.docker.com/engine/containers/run/) and [daemon security](https://docs.docker.com/engine/security/).

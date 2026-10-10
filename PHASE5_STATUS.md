# Phase 5 — Native Plugin Runtime Isolation

Implemented a runtime abstraction and separate Node.js process backend, preserving the SDK v1 methods and legacy frontend/config/action behavior. This is failure isolation for administrator-reviewed code. Untrusted community execution remains disabled until an OS/container sandbox backend is implemented.

## Delivered

- `server/plugins/runtime`: InProcessRuntime, ProcessRuntime, SDKGateway, standalone worker and versioned wire helpers.
- Explicit runtime selection through manifest preference or overriding administrator policy. Legacy plugins retain trusted in-process compatibility. Process mode requires SDK v1 and an explicit unsandboxed-process trust opt-in. Container selection fails closed; no fallback.
- Private per-worker IPC with protocol version/session token, opaque server-assigned invocation scopes, strict JSON/method validation and structured errors. Authenticated contexts expire; background contexts have no user authority. Native SDK authorization remains inside ABS.
- Initialization, enable/disable hooks, actions, configuration, child and parent resource cleanup, explicit restart and bounded automatic crash recovery. No action replay. Restart success persists enabled intent; disable cancels pending recovery.
- Module/hook/callback deadlines, independent heartbeat, bounded IPC/scopes/resources/background queues, V8 heap cap, and Linux prlimit for CPU/descriptors/file size/core dumps. Dedicated POSIX process groups are killed on teardown. Full process-tree security/resource limits require the future sandbox backend.
- Minimal worker environment and private temporary cwd; no ABS managers, models, database connections or credentials passed through the SDK. Raw child stdout/stderr discarded; plugin-specific SDK logs retained.
- Runtime health via plugin list API and existing management UI, plus administrator Restart control/API.
- [Updated developer guide](sdk/DEVELOPER_GUIDE.md), [protocol/operator reference](sdk/RUNTIME_PROTOCOL.md), [security threat model and sandbox backend design](sdk/ISOLATION_THREAT_MODEL.md), updated SDK schema/types and starter instructions.

## Validation

Verified on unpackaged Node 24 and Linux with local Chrome:

- Server TypeScript build, backend targeted ESLint, optional SDK type check and `git diff --check` pass.
- **418 backend tests pass**, including 18 new runtime/gateway tests. These cover real worker startup/actions/config, native SDK reuse, scrubbed environment, actual Linux kernel CPU/file/descriptor/core limits, forged/expired scopes, missing grants, malformed/direct IPC, flooding, crashes, unexpected exits, infinite loops during load/init/action, idle hangs, concurrency, events/jobs/cleanup (including concurrent asynchronous close/stop), blocked shutdown, resource cancellation after request expiry, parent queue bounds, exponential restart delays/exhaustion, retry persistence, disabled feature guard and explicit restart.
- Nuxt frontend generate passes.
- Chrome workflows pass for legacy Phase 2/3 plugins, the SDK starter in a child process (including new PID after Restart), metadata reads/writes/config persistence/error recovery/disable, and ordinary-user admin denial.
- Separate Chrome run confirms normal ABS startup/login with plugins globally disabled, no discovery and plugin API 404.
- Default in-process SDK/legacy Chrome regression also passes.

Tests use isolated databases and temporary plugin directories. No user data or remote packages are used by the fixtures. Browser logs/artifacts are temporary files under `/tmp`.

## Compatibility and deployment

No Phase 5 database migration or release-version change was introduced. Existing Phase 4 migration alignment and tests remain in place. Legacy advanced-metadata continues using its trusted internal adapter; pinning the administrator policy to process mode intentionally rejects legacy plugins instead of downgrading isolation. Packaged ABS executables reject process mode; Windows/macOS execution and limit enforcement require platform verification before release.

Use `ALLOW_PLUGINS=1` to enable the framework. For a reviewed SDK v1 plugin, declare `runtime: "process"` and explicitly set `ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS=1`. `ABS_PLUGIN_RUNTIME=process` overrides manifests for a process-only deployment. See the operator reference for deadlines, heap limits, backoff and health. Newly installed plugins remain disabled; restart installs no code.

## Security limits and remaining milestone

The child executes under the ABS OS user and can use Node built-ins. Environment scrubbing, scoped SDK grants, private cwd, IPC tokens and lifecycle cleanup do not remove its filesystem/network privileges. V8 heap limits do not bound Buffers/native memory; Linux rlimits do not create cgroup-wide limits. Raw Node IPC is decoded before application bounds checks. POSIX process groups do not contain deliberate descendant escape. These risks are explicitly described in the threat model.

The container/OS backend is designed, **not implemented or validated**. It must provide separate identity, restricted immutable mounts, no ABS credentials/shared writable storage, denied network by default, syscall/OS policies, enforced cgroup quotas, complete tree teardown and bounded framing before JSON decode. Selecting it currently refuses execution. Marketplace, remote installation and automatic downloads remain absent.

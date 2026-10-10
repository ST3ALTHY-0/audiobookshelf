# Phase 7 — optional sandbox runtime

Implemented and validated on 2026-10-10 against the existing v2.37.1-derived plugin preview. No database migration, dependency, registry, remote plugin installer or automatic updater was added. No Docker requirement was introduced for ordinary ABS. Sandbox settings were used only for private validation processes; deployment activation remains an administrator choice.

## Delivered

- `SandboxRuntime` implements the existing runtime interface and inherits authenticated SDK RPC, bounded invocations, heartbeat, structured errors and restart supervision from `ProcessRuntime`.
- Explicit `sandbox` selection and compatible `container` alias. Required administrator opt-in and immutable locally reviewed worker image. A sandbox manifest cannot be downgraded by a trusted runtime preference. Missing prerequisites, failed recovery or failed verification refuses execution.
- One container per plugin, with configurable memory/swap/CPU/PID/tmpfs and concurrent-container limits; all capabilities dropped, UID/GID 65532, no-new-privileges, default seccomp, read-only root, private namespaces, and network `none`. No host storage, ABS data, media, credentials or management sockets are mounted.
- Security verification of Docker configuration and effective kernel controls before plugin loading. Runtime kernel preflight rejects execution if controls are absent.
- Approved package snapshot copied into a stopped staging container, committed as a private owner/instance-labeled image, then launched in a new restricted container. Staging executes no code. Package ZIP validation and digest-bound administrator review remain mandatory.
- Authenticated, bounded newline JSON stdio transport carries the existing SDK v1 protocol. Server owns permissions, actor scopes and native authorization. Logs remain plugin-specific; malformed protocol output is rejected before unbounded decoding.
- Lifecycle integration covers initialization, config/actions, disable/disposers, restart/backoff, forced descendant teardown, updates, automatic/manual rollback and uninstall. Normal stop removes containers, private images and host snapshots. Metadata-owner labels scope startup orphan cleanup; failed cleanup blocks future sandbox execution pending recovery.
- Plugins UI reports sandbox availability, selected runtime and failures, retains lifecycle health/restart controls, explains every permission, highlights unchecked expanded grants, and distinguishes sandbox approval from trusted server-privilege execution.
- Existing trusted in-process, subprocess, legacy metadata plugin and SDK starter functionality preserved.

## Verification

All final checks passed:

| Check | Result |
| --- | --- |
| Full backend suite without sandbox configured | 442 passing; 15 explicitly opt-in real-Docker tests pending in this invocation |
| Docker-enabled security/integration invocation | 17 passing: 2 selection checks plus 15 actual-container tests |
| Server TypeScript build | Passed |
| Nuxt production build/static generation | Passed |
| Changed backend/test JavaScript ESLint | Passed |
| SDK declaration type check | Passed |
| `git diff --check` | Passed |
| Chrome full plugin workflows | Passed: legacy frontend, advanced metadata, trusted subprocess SDK, sandbox package management |
| Chrome with plugins globally disabled and no Docker configuration | Passed: startup/login, no discovery, plugin API unavailable |

Actual Docker Engine 29.1.3 on Linux amd64 with cgroup v2 was used, rather than mocked Docker calls. Tests read `/proc`/cgroup state inside containers and exercise:

- UID, seccomp, no-new-privileges, zero capabilities, readonly root/code/worker and private writable scratch.
- No host secret/database/media/socket access, no inherited ABS secret, no external or host network connection.
- Native SDK reads, scoped storage/config, authorization, missing permissions, forged actors/scopes and malformed protocol frames.
- Crash and infinite-loop containment, responsive host event loop, concurrent filesystem/capability isolation.
- Host jobs/events and child cleanup, forced descendant removal, restart/backoff, owner-scoped orphan cleanup.
- Actual tmpfs exhaustion (`ENOSPC`), actual PID exhaustion (`EAGAIN`), and native Buffer memory exhaustion with daemon-confirmed cgroup OOM kill.
- Concurrent-container budget, unavailable image refusal and worker preflight refusal with missing kernel restrictions.
- Real API ZIP install, disabled-by-default approval, enabled update, configuration/storage preservation, failed-init rollback, reviewed manual rollback and retain/delete uninstall.

The existing full suite continues to cover ZIP traversal/symlinks, manifest/API errors, archive limits, duplicate IDs, unauthorized/globally-disabled requests, installation concurrency, transaction recovery and migrations. Chrome additionally covers permission explanations/approval, new grants unchecked during updates, availability display, sandbox restart and audiobook actions, update failures/rollback and removal, with other ABS library data unchanged.

Reproduce from the repository root with supported Node 24 and Docker access:

```sh
npm run build:server
# In client/: npm run generate
node node_modules/mocha/bin/mocha.js dist-server/test

docker build --network=none -f sandbox/Dockerfile -t abs-plugin-sandbox:local .
ABS_PLUGIN_SANDBOX=1 ABS_TEST_SANDBOX=1 \
ABS_PLUGIN_SANDBOX_IMAGE=$(docker image inspect abs-plugin-sandbox:local --format '{{.Id}}') \
node node_modules/mocha/bin/mocha.js \
  dist-server/test/server/managers/PluginSandboxRuntime.test.js \
  dist-server/test/server/controllers/PluginPackages.test.js \
  --grep 'Real Docker|real sandbox|Sandbox selection'
```

For Chrome, use `test/browser/plugins.e2e.cjs` with `VERIFY_SANDBOX_RUNTIME=1`, `VERIFY_PACKAGES=1`, other existing verification flags and the sandbox settings above. It requires playwright-core and Chrome, using private temporary ABS databases and library fixtures. The globally-disabled invocation uses `VERIFY_PLUGINS_DISABLED=1` with no sandbox settings.

## Limits and follow-up qualification

This is a stronger container boundary, not a guarantee against Linux kernel/runtime escapes or every resource attack. The Docker controller has privileged daemon access. A dedicated constrained controller/daemon, additional LSM/user-namespace verification, aggregate IO/disk quotas, independent security review and broader platform CI remain hardening work. No network egress or network proxy is supported; network-dependent providers must remain explicitly trusted pending a separate audited gateway design. Already accepted SDK mutations are not undone by runtime termination or rollback.

Windows/macOS Linux Docker Desktop, rootless Docker, ARM images and packaged ABS binaries were not validated in this Linux amd64 run. The implementation is mount-free and requires an external Docker CLI/verified Linux daemon, but those deployments require qualification before release. Windows-container mode, missing seccomp/cgroup controls or unavailable sandbox resources fail closed. Docker itself remains optional for normal ABS and trusted plugin deployments. ABS crash/daemon failure can leave labeled artifacts until owner-scoped startup/manual cleanup; one ABS writer per stable metadata root is required.

See [administrator setup](sdk/SANDBOX_ADMIN.md), [SDK/runtime compatibility](sdk/SANDBOX_COMPATIBILITY.md), [updated threat model](sdk/ISOLATION_THREAT_MODEL.md), and [local package workflow](sdk/PACKAGE_MANAGEMENT.md).

# Plugin runtime threat model

## Boundaries and trusted components

Treat community JavaScript as malicious. Protect ABS databases, authentication secrets, metadata/config, audiobook media, other plugins and host availability. The ABS process, SDK gateway, administrator, selected image, Docker CLI/daemon and host kernel are trusted components. Manifests request capabilities; they do not prove safety.

`in-process` gives plugins ABS privileges. `process` provides failure isolation and limited resource controls, **not a security sandbox**; its explicit `ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS=1` opt-in remains required. Both are for reviewed trusted code. Phase 7's optional `sandbox` backend supplies a stronger Linux container boundary, with no fallback. It requires explicit administrator configuration and package execution approval. Ordinary ABS does not require Docker.

A sandbox manifest (`sandbox` or the compatible `container` alias) cannot be downgraded by a trusted-runtime server preference. `ABS_PLUGIN_RUNTIME=sandbox` forces SDK plugins into this backend and refuses legacy code. Unsupported SDK versions/runtimes, unapproved permission expansion and changed managed packages are rejected. See [installation review](PACKAGE_MANAGEMENT.md) and [sandbox setup](SANDBOX_ADMIN.md).

## Threats and controls

| Threat | Sandbox control | Remaining limitation |
| --- | --- | --- |
| Read/modify ABS databases, media, credentials, host files | No host mounts; only reviewed minimal image, copied plugin package and private tmpfs; narrow SDK DTOs and explicit methods | Kernel/runtime or controller compromise defeats this boundary; image must contain no secrets |
| Docker/container-management access | No management sockets, host network, host mounts or service credentials inside plugin containers | ABS's controller daemon access is privileged and must be secured separately |
| Privilege escalation or host signaling | UID/GID 65532; all capabilities dropped; no-new-privileges; default seccomp; private PID/IPC/cgroup namespaces; readonly root | Shared host kernel remains an attack surface; user namespaces and AppArmor/SELinux are optional host hardening, not verified here |
| Internet/LAN/ABS HTTP access | Network `none`, isolated loopback, no exposed ports, no egress capability | Network-dependent metadata providers cannot use SDK v1 sandbox; no audited proxy implemented |
| Memory/CPU/PID/tmpfs exhaustion | Verified cgroup v2 memory/swap/CPU/PID limits; bounded noexec tmpfs; fd/core limits; concurrent-container budget | Limits consume real host resources; operator must budget aggregate load; no generic host disk/IO bandwidth quota |
| Crash, infinite loop, idle event-loop blocking | Separate container; execution deadlines and heartbeat; force removal kills container descendants; bounded exponential restart | Daemon unavailability may delay termination; orphan containers recovered on restart; no guarantee against every denial of service |
| Forged actors, scopes, methods or cross-plugin RPC | Private stdio channel; random per-launch token; per-request opaque actor scopes; fixed default-deny method map; host permission/user/library checks | Granted SDK operations can cause malicious authorized changes; plugin can see capabilities for its own active invocations |
| Malformed/oversized/flooded IPC | Bounded newline frames checked before JSON parse; JSON depth/size checks; rate, queue, scope and resource caps | A bounded amount of CPU/memory is still spent rejecting malicious traffic |
| Poisoned package or image | Existing ZIP traversal/symlink/entry/CRC/expansion limits; staged digest bound to approval; snapshot verified again before use; immutable administrator image ID | Hashes do not establish authorship; operator and host package/image storage must be trusted |
| Code executing during installation inspection | No require/import, npm hooks or plugin entrypoint execution; staging container remains stopped | Administrator-approved update of an enabled plugin executes new init after replacement, with rollback on failure |
| Leak listeners, timers, descendants or files | Parent owns SDK listeners/jobs; cooperative plugin disposers; revoke gateway; forced whole-container deletion; private layer cleanup | Accepted SDK side effects are not undone by killing code or rolling back versions |
| Orphan runtime after ABS crash | Docker restart policy disabled; ownership labels; startup reaping limited to stable metadata-root owner | ABS may need restart/manual cleanup if daemon unavailable or metadata-root identity changes |

Docker configuration is inspected before attach/start. The reviewed worker checks effective UID, capability masks, seccomp, no-new-privileges, cgroup memory/swap/CPU/PIDs, network interfaces, readonly root and tmpfs mount flags **before** requiring plugin code. Failed checks exit without loading the plugin. The backend is unavailable on hosts without enforceable controls; declarations alone are not treated as sandbox proof.

No host filesystem is mounted even read-only. ABS copies an approved snapshot into a stopped staging container, commits a private image layer, removes staging and creates the actual runtime with restrictive settings. The private layer is owner/instance labeled; it contains plugin package code, not ABS configuration or media. Containers/images are removed on stop/update/rollback/uninstall. Container stdout is reserved for RPC; `context.log` supplies structured, permission-scoped logging. Raw stderr is discarded and Docker logging disabled to prevent unbounded daemon log files.

Storage/config live in ABS and are plugin-scoped. Metadata reads/updates require a live authenticated administrator action and native item access checks; updating metadata also requires native update authority. No raw SQL, filesystem, credential, arbitrary property resolution, login token or manager handle crosses the gateway. Background event payloads may contain item/library IDs for the granted subscription and have no impersonated actor. Already accepted native operations may finish after worker failure; initialization must tolerate repeated execution. Actions are not automatically retried.

## Validation and release boundaries

Real Linux Docker tests exercise effective restrictions, actual tmpfs/PID/memory pressure (including OOM kill), filesystem/network denial, forged RPC, malformed output, crash/loop supervision, concurrent isolation, lifecycle cleanup, orphan ownership and transactional package update/rollback/uninstall. These are deployment tests, not a formal escape audit. Windows/macOS Docker Desktop, rootless Docker and packaged ABS need their own platform qualification; unsupported effective controls refuse execution. No claim is made that containers resist every kernel exploit.

Keep kernel, Docker, Node image and ABS maintained. Review permissions and image contents before enabling code. Use a dedicated daemon/host where feasible; a constrained out-of-process controller, explicit LSM policies, audited network gateway, aggregate disk/IO quotas, independent security audit and broader platform CI remain future hardening. Phase 7 introduced no registry. Phase 8 adds an optional unpublished, checksum-verified GitHub registry with explicit sandbox approval; see the [registry threat model](../registry/SECURITY.md). Automatic installation/execution remains disabled.

Sources: Docker [runtime/resource controls](https://docs.docker.com/engine/containers/run/), [CLI security options](https://docs.docker.com/reference/cli/docker/container/run/), and [daemon security](https://docs.docker.com/engine/security/). Node's [child-process documentation](https://github.com/nodejs/node/blob/main/doc/api/child_process.md) explains process IPC; the [Node permission model](https://nodejs.org/download/release/v24.21.0/docs/api/permissions.html) is not used as a malicious-code sandbox here.

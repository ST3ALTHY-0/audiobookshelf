# Plugin runtime interface and IPC protocol v1

Runtime adapters implement `start()` (returns supported hook proxies), `invoke(method, context, args)`, `stop()` and `health()`. `dead` and `kind` support failure handling. PluginManager owns enable intent, callback serialization, SDK state, persistence and restart policy. InProcessRuntime uses legacy/v1 contexts; ProcessRuntime accepts SDK v1 only. A future sandbox adapter implements the same interface.

Each start creates a fresh child, temporary cwd, channel token, SDK gateway and invocation namespace. Parent bootstrap provides only an entrypoint path. No database, ABS managers, environment credentials or login tokens cross IPC. Worker imports only the wire/error helpers and the plugin entrypoint. The child still has ordinary Node/OS privileges in the unsandboxed backend.

All frames have `{v:1, token, type, ...}`. Wire data are finite, acyclic plain JSON, maximum 1 MiB and depth 16. SDK argument arrays and invocation arguments are limited to 64 KiB. Channels are private inherited IPC descriptors. Tokens prevent accidental cross-session messages, not malicious same-UID host access.

| Direction/type | Fields | Meaning |
| --- | --- | --- |
| Parent `boot` | `entryPath` | Load and validate exports |
| Child `ready` | `hooks` | Supported lifecycle/action/config hooks |
| Parent `invoke` | `id,scope,info,method,args` | Execute hook/callback/disposers with a server-assigned context |
| Child `result` | `id,data` or `id,error` | Resolve an invocation |
| Child `sdk` | `id,scope,method,args` | Request an allowlisted SDK operation |
| Parent `sdk-result` | `id,data` or `id,error` | SDK response |
| Parent `ping` / child `pong` | none | Independent worker liveness |
| Child `fatal` | `error` | Entrypoint/protocol failure |

`info` contains SDK version, plugin identity, `{id,type}` user or null, and permitted declared UI actions. `scope` is an opaque random capability assigned by ABS; the child cannot supply a user ID to elevate authority. Request scopes expire on completion; one background scope has no user authority and lasts only that activation. Gateway close revokes all scopes. Known RPC methods map directly to public SDK methods; arbitrary property paths are never resolved. Grants and native account/item authorization remain inside the server-side SDK.

Parent owns events/jobs. Child registration identifies a local callback; gateway checks the SDK grant and records an idempotent disposer. Delivery invokes that callback using a background context. The existing synchronous SDK `subscribe`/job registration signatures still return a disposer; registration itself crosses IPC asynchronously. The worker waits for registrations/log sends before returning from a hook, so init registration failures reject enable. Code needing immediate registration completion should use the in-process contract only until a future SDK exposes an explicit async registration barrier. Callbacks must use the supplied background context; completed action contexts cannot be retained.

SDK storage/read APIs remain promises. UI result validation, errors.create and declared actions.list remain synchronous local helpers, while resource allocation and data access are server-controlled. Use context.log; raw stdout/stderr are discarded to avoid unmanaged logging floods. Log sends are acknowledged before a hook finishes. Transport shutdown discards the child callback registry.

Defaults: 10-second module/hook/callback deadline; heartbeat every second, unresponsive after 5 seconds; 64 pending invocations, 64 in-flight SDK calls, 64 scopes, 128 managed resources, 128 queued background callbacks, 200 inbound messages/second. Linux workers use prlimit (CPU soft/hard 300/305 seconds of process lifetime, 128 descriptors, 16 MiB per file, no core dumps), plus a 128 MiB V8 heap cap. These are not total memory or aggregate process-tree limits. Other platforms receive the heap/deadline/IPC limits and report Linux limits unavailable. POSIX workers lead a dedicated process group, killed on termination; Windows kills the worker directly.

Restart delays are 1s, 2s and 4s, maximum three automatic attempts. A worker that stays enabled for 60s resets its failure budget. Restart re-runs init/onEnable; completed and failed actions are never replayed. Disable/shutdown cancels backoff and suppresses recovery. `POST /api/plugins/:id/restart` requires existing admin middleware and performs disable followed by enable, resetting the recovery budget. Enabled process plugins expose Restart in the existing management UI.

`GET /api/plugins` adds `enabled` intent and `health`: runtime, state, pid, protocolVersion, timestamps, lastExit, error, limits, restartAttempts and nextRestartAt. Structured failure codes include EXECUTION_TIMEOUT, HEARTBEAT_TIMEOUT, RUNTIME_EXITED, PROTOCOL_ERROR, RESOURCE_LIMIT, RESTART_EXHAUSTED, TRUST_REQUIRED, SDK_REQUIRED, SANDBOX_UNAVAILABLE and RUNTIME_UNAVAILABLE. Existing error strings/response envelopes are retained.

Graceful disable runs onDisable, legacy shutdown, registered child disposers, then parent SDK disposers and worker termination. Deadline/crash skips unavailable child hooks, forcibly removes parent resources, and revokes contexts. Child cleanup errors from a responsive worker retain the existing re-enable block; an unresponsive worker can be forcibly terminated and later enabled. Native operations already accepted by ABS may finish; process termination is not transactional rollback.

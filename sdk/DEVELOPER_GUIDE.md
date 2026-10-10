# Native plugin SDK v1

This preview supports administrator-installed, trusted JavaScript plugins in ABS or an opt-in Node.js worker process. The public SDK uses plain JSON requests and snapshots, with native managers hidden behind `server/plugins/SDKHost.js`. The same interface now serves trusted process and sandbox RPC hosts. Phase 5 now implements an opt-in child-process host for reviewed code; Phase 7 adds an optional verified Linux container sandbox. See [sandbox administrator setup](SANDBOX_ADMIN.md) and [compatibility](SANDBOX_COMPATIBILITY.md).

## Trust and installation

In-process plugins share ABS memory. Unsandboxed workers retain the ABS OS user's filesystem, network and process privileges. Permission declarations authorize SDK operations; they do not sandbox JavaScript. Catching exceptions and disposing resources cannot stop event-loop blocking, memory exhaustion or direct internal modification. Install only code the administrator trusts. Phase 8 adds an opt-in, unpublished GitHub registry preview for sandbox packages; see [registry setup](REGISTRY_ADMIN.md). Public distribution remains gated on security review and publisher authentication.

Copy `examples/plugins/sdk-starter` and give it a unique UUID and name. Install the bundled demonstration with:

```sh
node examples/install-local-plugin.cjs sdk-starter /absolute/path/to/metadata
```

Place your own plugin folder under `<metadata>/plugins/`, containing `manifest.json` and `index.js`. Start ABS with `ALLOW_PLUGINS=1`, sign in as an administrator, enable it under Settings → Plugins, and configure it. Discovery occurs at startup; adding files requires a restart. No packages are downloaded by the installer. Dependencies must be supplied locally by the administrator.

## Manifest and compatibility

Declare `"apiVersion": "1"` (a string) and a `permissions` array. Unknown versions or permissions are rejected before executing the entrypoint. `version` describes your plugin, independently of the SDK version. See `manifest.schema.json`, the starter manifest, and the authoritative runtime validation in PluginManager.

Unversioned plugins retain the legacy internal context and receive an activation warning. The Phase 3 advanced-metadata plugin remains supported through this adapter. New v1 plugins receive only the public context; internal `Database`, `pluginInstance`, managers and filesystem paths are absent. Converting a legacy manifest to v1 requires replacing internal calls and declaring grants. Legacy string error messages and action/config response envelopes remain compatible.

## Context and authority

`context` contains `apiVersion`, `plugin: {id,name,version}`, `user: {id,type}|null`, `api`, `log`, `errors`, `lifecycle`, and `onDispose` (an alias for cleanup registration). Context objects are frozen; returned data are detached JSON snapshots.

Actions and configuration callbacks receive the authenticated administrator. Library, item, metadata and progress APIs recheck that account's active status, administrator role and library/item access on every operation. Metadata writes additionally require the native account update permission. Request contexts expire when their callback finishes: do not retain them for background work. Lifecycle, event and job callbacks have `user === null`; they can use plugin storage but cannot access user-owned library data. Event payloads expose only item/library IDs; do not treat them as delegated user authority.

## APIs and grants

| API | Grant | Result / behavior |
| --- | --- | --- |
| `api.library.list()` | `library.read` | Accessible `{id,name,mediaType}[]` |
| `api.library.get({id})` | `library.read` | One library |
| `api.items.get({id})` | `items.read` | `{id,libraryId,mediaType,title,duration,isMissing,isInvalid,createdAt,updatedAt}` |
| `api.items.list({libraryId,limit?,offset?})` | `items.read` | `{items,nextOffset}`; library required |
| `api.metadata.get({itemId})` | `metadata.read` | Book metadata snapshot |
| `api.metadata.update({itemId,patch})` | `metadata.write` | `{updated,metadata,warnings}`; native sanitization, database save, metadata file and socket update |
| `api.progress.list({userId?,limit?,offset?})` | `progress.read` | Current user's visible progress `{items,nextOffset}`; other users rejected |
| `api.storage.get(key)` | `storage.read` | Own value or `null` |
| `api.storage.set(key,value)` / `remove(key)` | `storage.write` | Own persistent JSON; return `null` |
| `api.storage.config.get()` / `set(object)` | `storage.read` / `storage.write` | Plugin configuration; set returns `null` |
| `api.events.subscribe(name,callback)` | `events.subscribe` | Idempotent async disposer |
| `api.jobs.every(ms,callback)` / `after(ms,callback)` | `jobs.schedule` | Idempotent async cancellation function |
| `api.ui.actions.list()` | `ui.actions` | Declared manifest extensions |
| `api.ui.result({message,details?})` | none | Validated action response; details are `{label,value}` strings |

Pagination defaults to 50, maximum 100; offset is 0–1,000,000. `nextOffset` can point to an empty final page. Progress records include `id,userId,itemId,episodeId,duration,currentTime,isFinished,ebookProgress,updatedAt`, with stable ABS library item IDs.

Book metadata includes nullable strings `title,subtitle,publishedYear,publishedDate,publisher,description,isbn,asin,language`; arrays `authors: {id,name}[]`, `series: {id,name,sequence}[]`, `narrators,genres,tags`; and booleans `explicit,abridged`. Update accepts these scalar strings, string arrays and booleans, but authors and series are read-only in v1. Titles cannot be empty. Covers and filesystem paths are not writable. A metadata-file failure returns a warning after the database save; do not assume the operation was rolled back.

Storage is scoped to the plugin UUID, serialized to prevent lost concurrent writes, and survives disable/restart. Keys are 1–128 characters using letters/digits followed by letters/digits/`_.:-`; prototype keys are rejected. Inputs/config/individual values are limited to 64 KiB, total storage to 256 KiB, nesting to 16, API outputs to 1 MiB. Only finite, acyclic plain JSON is accepted. Storage is not encrypted and is not a secret vault. Calling config.set directly skips your onConfigSave validator; use that method only with already validated data.

## Lifecycle and resources

Export `init(context)`; optional exports are `onEnable(context)`, `onDisable(context)`, `shutdown(context)` (legacy), `onAction(context,name,target,data)` and `onConfigSave(context,config)`.

Each activation creates a new runtime, calls init and then onEnable. Disable stops accepting new actions/resources, drains serialized work, calls onDisable then shutdown, drains tracked SDK operations, and runs registered disposers in reverse order. The old runtime is revoked. Initialization failure also disposes resources registered before the failure. Cleanup errors are reported and re-enable is blocked to avoid duplicating leaked resources. Cleanup runs even if saving the disabled state fails; that persistence error is surfaced.

Managed events are `items.updated`, `metadata.updated`, `library.updated`. They notify after native saves and enqueue callbacks `(event,backgroundContext)` without awaiting plugin execution inside the native save. They are not a durable event stream. Jobs receive `(backgroundContext)`; recurring jobs do not overlap their own callbacks. Intervals must be at least 100 ms. Manual unsubscribe/cancel prevents queued callbacks. Disable automatically removes managed hooks and timers.

Use `context.lifecycle.onCleanup(async background => { ... })` for external resources you create. Register cleanup immediately after allocation and make it reliable. Raw Node timers, listeners, subprocesses and network connections are not tracked automatically. Trusted callbacks that never resolve can prevent graceful disable; lifecycle handling does not provide fault isolation.

## Configuration, actions and errors

Manifest `config.formFields` uses the existing typed frontend fields (`text`, `password`, `url`, `number`, `checkbox`); consult the starter and advanced-metadata manifests for supported options. Validate server-side in onConfigSave and return `{config: normalizedObject}`. The manager persists only a successful result; throw a structured error for rejection.

Declare context-menu actions in `extensions` with a unique `name`, `label`, `target: "item.detail.actions"`, optional `mediaTypes`, and optional `prompt: {message,formFields}`. The existing frontend lists enabled actions and renders their prompts/results. `onAction` receives `data.entityId` and `data.promptData`; validate them and let SDK authorization check the item.

```js
exports.onAction = async (context, name, target, data) => {
  const metadata = await context.api.metadata.get({ itemId: data.entityId })
  return context.api.ui.result({ message: metadata.title || 'Untitled' })
}
```

Declare `metadata.read` for this example. Use `context.log.debug/info/warn/error(message, optionalJSON)`; ABS prefixes messages with your name and UUID. Avoid secrets. Throw `context.errors.create('INVALID_ARGUMENT', 'Explain the correction', optionalJSONDetails)`. SDK codes include `AUTH_REQUIRED`, `PERMISSION_DENIED`, `NOT_FOUND`, `INVALID_ARGUMENT`, `INTERNAL_ERROR`, `CONTEXT_EXPIRED`, `PLUGIN_DISABLED`, and `CLEANUP_FAILED`. API errors preserve the legacy `error` string and add `code`/optional `details`. Unexpected SDK host errors are sanitized; uncaught plugin failures are reported as `PLUGIN_FAILED`. Event/job failures appear in logs and plugin list `errorInfo` without rejecting the native save.

## Validation and release migration

Run `npm run build:server`, then the backend Mocha suite under the Node version supported by ABS. SDK tests exercise actual SQLite models, authorization, metadata files, sockets, storage, errors and cleanup. Browser fixtures exercise both legacy examples and the SDK starter through the generated frontend.

The inherited `v2.17.7` migration was moved to `v2.37.2-add-plugins-table.js` for this repository's `2.37.2-plugin-sdk.0` preview (baseline v2.37.1). Migration tests run the actual MigrationManager against an existing baseline database and a preexisting prototype plugins table. Downgrade intentionally preserves this additive table and plugin data; it does not remove schema. New databases use model sync. An upstream release must choose a free migration/release version against its then-current history and repeat these checks. This local preview is not a claim of alignment with a future upstream release.

## Phase 5 runtime selection

SDK v1 plugins can now run in a separate Node.js process using the same `context.api` methods and action/config frontend. Add `"runtime": "process"` to an administrator-reviewed plugin manifest and explicitly set `ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS=1`. The legacy-compatible default remains `in-process`; declaring `"runtime": "in-process"` makes that preference explicit. The server setting `ABS_PLUGIN_RUNTIME=process` pins all plugins to process execution and rejects legacy plugins; it overrides ordinary trusted manifest preferences. A manifest requiring `sandbox` is never downgraded by this setting. `ABS_PLUGIN_RUNTIME=sandbox` (or `container`) requires the optional verified sandbox backend and refuses execution if unavailable.

The Phase 3 advanced metadata plugin remains an unversioned, trusted in-process plugin. Do not pin the whole server to process mode when you need that legacy adapter. To test both together, select `process` only on the SDK starter manifest. Existing configuration/storage remain in ABS; restart requires no database schema change.

Operator settings `ABS_PLUGIN_EXECUTION_TIMEOUT_MS` (100–60000, default 10000) and `ABS_PLUGIN_HEAP_MB` (32–512, default 128) control process deadlines and V8 heap limits. Heartbeats detect idle hangs. Automatic crash recovery uses three exponential-backoff attempts and reinitializes the plugin. Actions are never automatically retried; make init and external side effects safe to repeat. Disable cancels recovery. The admin UI displays runtime health and Restart for enabled process plugins. Use Refresh to retrieve current health; it does not poll automatically.

The process SDK exposes no raw filesystem or managers, and scrubs inherited environment credentials. **The worker itself still runs as the ABS OS user with filesystem/network access.** This mode is for trusted, reviewed code. Untrusted community execution requires the [sandbox backend design and threat model](ISOLATION_THREAT_MODEL.md). Do not claim V8 limits, Linux rlimits, IPC tokens or Node permission flags are a security sandbox.

See [runtime protocol and lifecycle details](RUNTIME_PROTOCOL.md) for limits, callback registration timing, health, structured failures, and restart behavior. The implementation is verified on an unpackaged Node 24 Linux server; packaged ABS executables reject process mode. Windows/macOS portability and enforcement require platform testing before release.

## Phase 6 local packaging

Administrators can now inspect and install local ZIPs without restarting ABS. New installs remain disabled until explicitly enabled. Every package requires trust/permission review; updates do not automatically grant new permissions. Local updates support automatic rollback on failed active-version initialization, a retained previous-version backup for explicit rollback, and uninstall with optional configuration/storage retention. See the [package management guide](PACKAGE_MANAGEMENT.md) for package layout, limits, API, approval, configuration compatibility and recovery behavior. The optional Phase 8 registry reuses this inspection/approval pipeline for checksum-verified GitHub release packages. No automatic installation or execution is enabled; see [registry setup](REGISTRY_ADMIN.md) and [publishing](../registry/PUBLISHING.md).

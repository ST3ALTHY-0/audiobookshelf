# Administrator-controlled plugin framework

Plugins are trusted Node.js code running inside Audiobookshelf. This preview builds on the v2.37.1 backend and Nuxt client, with local release version `2.37.2-plugin-sdk.0`. New plugins should use the [SDK v1 developer guide](sdk/DEVELOPER_GUIDE.md) and [starter](examples/plugins/sdk-starter/README.md). Unversioned plugins retain the legacy context documented below. Phase 5 adds an opt-in process runtime for reviewed SDK plugins; see [runtime/operator reference](sdk/RUNTIME_PROTOCOL.md) and [security threat model](sdk/ISOLATION_THREAT_MODEL.md). Phase 6 adds administrator-reviewed local ZIP installation, updates, rollback and removal; see the [package guide](sdk/PACKAGE_MANAGEMENT.md). Public distribution, a marketplace, automatic downloads and a security sandbox remain separate milestones.

## Installation and first use

1. Set `ALLOW_PLUGINS=1` on the ABS server and restart it.
2. Prefer Settings → Plugins → Install from ZIP for a reviewed managed package. For the legacy manual development workflow, copy a trusted plugin directory into `<metadata>/plugins/`. Each directory must contain `manifest.json` and `index.js`; the directory name must match the manifest name. Restart ABS after adding/removing/updating files.
3. Sign in as an administrator or root user. Open Settings → Plugins.
4. Newly discovered plugins are **disabled**. Enable one, then open Configure and save its settings.
5. Open an item’s More menu to run the plugin’s declared actions.
6. Disable the plugin before removing its files. Restart after removal; its stored record is shown as missing.

For local development, `DEV_PLUGINS_PATH` can point to an additional folder containing plugin directories. Duplicate IDs are rejected after the first discovered directory. No plugin code is executed by discovery or while the entire feature is disabled. Enabling executes `index.js`, including its top-level code. Keep top-level code free of side effects.

## Manifest

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "example-plugin",
  "version": "1.0.0",
  "description": "A trusted local plugin",
  "config": {
    "description": "Configure the plugin before using it.",
    "formFields": [
      { "name": "message", "label": "Message", "type": "text", "required": true }
    ]
  },
  "extensions": [
    {
      "name": "inspect",
      "label": "Inspect metadata",
      "target": "item.detail.actions",
      "mediaTypes": ["book"],
      "restrictToAccountTypes": ["admin", "root"],
      "prompt": { "message": "Inspect this audiobook?", "formFields": [] }
    }
  ]
}
```

The ID must be a UUID; version must be valid semver. Extension names must be unique. Supported fields are text, password, URL, number and checkbox, with unique identifier names, labels and optional `required`, `default`, `placeholder`, `min`, `max`. Number and checkbox values are sent as numbers and booleans. Other inputs are strings. Browser constraints improve the form experience; plugins must validate configuration and prompt values themselves.

The currently supported action target is `item.detail.actions`. `mediaTypes` and `restrictToAccountTypes` restrict actions in both the menu and backend. All plugin endpoints additionally require administrator/root access and the feature flag.

## Developer callbacks

```js
exports.init = async (context) => {
  const timer = setInterval(() => {}, 60000)
  context.onDispose(() => clearInterval(timer))
}

exports.onConfigSave = async (context, config) => {
  if (typeof config.message !== 'string' || !config.message.trim()) {
    return { error: 'Message is required' }
  }
  return { config: { message: config.message.trim() } }
}

exports.onAction = async (context, name, target, data) => {
  return { message: context.pluginInstance.config.message }
}
```

`init(context)` is required and may be async. It runs on enable and on startup for previously enabled plugins. Configuration is available at `context.pluginInstance.config` and may initially be null. Defaults should be handled by the plugin; form defaults are applied in the browser.

`onConfigSave(context, config)` is optional. Return `{ error: 'User-facing explanation' }` or `false` to reject; throw for unexpected failures. On success return `{ config: normalizedConfig }`, or `true`/undefined to accept the submitted configuration. **The manager owns persistence. Do not save the database record in this callback.** Configurations can only be saved while the plugin is enabled. Do not mutate runtime state on rejected saves.

`onAction(context, actionName, target, data)` is optional. Return false or `{ error }` for failure; throw for unexpected failure. Return true/undefined for generic success, or `{ message, details: [{ label, value }] }` for a user-readable result in the dialog. `data` contains `entityId`, `entityType: 'libraryItem'`, `promptData`, and an authenticated `userId` supplied by the server. The server validates action/target, account restrictions, media type and access to the requested item. Never rely on a browser-provided actor ID.

## Metadata and services

For unversioned legacy plugins, context provides Logger, Database, SocketAuthority, TaskManager, ShareManager, RssFeedManager, PodcastManager, pluginInstance and onDispose. These expose ABS internals and are not the stable SDK v1 interface or a security boundary. The PodcastManager value is the module export (currently a class); prefer the metadata/database example for this milestone.

For current audiobook metadata:

```js
const item = await context.Database.libraryItemModel.getExpandedById(data.entityId)
if (!item || item.mediaType !== 'book') return { error: 'Audiobook unavailable' }
const book = item.media
// book.title, book.authors, book.narrators, book.series, book.isbn, book.asin, etc.
```

See the separate advanced metadata example milestone for a complete installable implementation.

## Enable/disable and cleanup

Register cleanup immediately after allocating each resource, so partial initialization can be cleaned up too:

```js
const listener = () => {}
emitter.on('event', listener)
context.onDispose(() => emitter.off('event', listener))

context.Database.models.book.addHook('afterSave', 'my-plugin-hook', listener)
context.onDispose(() => context.Database.models.book.removeHook('afterSave', 'my-plugin-hook'))
```

`shutdown(context)` is optional, awaited before disposal callbacks. Disposal callbacks run in reverse registration order, including after failed initialization. Cleanup continues through individual failures. Re-enable is blocked after failed cleanup until a process restart. A module remains in Node’s require cache: reset per-enable state in init rather than expecting top-level code to run again.

Callbacks, configuration saves and enable/disable transitions are serialized per plugin. Disable waits for earlier operations, prevents later actions, persists disabled intent, and releases registered resources. Graceful server shutdown cleans resources without clearing persisted enabled intent. This cannot stop code that blocks Node, waits forever, exhausts memory, or creates resources without registering cleanup.

## API

All routes require authenticated administrator/root access and `ALLOW_PLUGINS=1`.

| Method | Path | Response / body |
|---|---|---|
| GET | `/api/plugins` | `{ plugins: [{ id, manifest, status, error }] }` |
| GET | `/api/plugins/:id/config` | `{ config }` |
| POST | `/api/plugins/:id/config` | Body `{ config }`; success `{ success: true }` |
| POST | `/api/plugins/:id/enabled` | Body `{ enabled: boolean }`; success `{ success: true }` |
| POST | `/api/plugins/:id/action` | Body `{ pluginAction, target, data }`; success `{ success: true, data }` |

Statuses: disabled, enabling, enabled, disabling, error, missing. Rejected callbacks/requests use 400 with `{ error }`; unauthorized users get 403, disabled feature/unknown plugins get 404, and unexpected controller failures get 500. Internal config and prompt values are not written to controller logs.

## Verification

Use Node.js 24, matching the app runtime. Build the server before running tests. The plugin HTTP integration tests exercise the actual API router, manager, module callbacks and SQLite, with injected authentication. The browser check uses a real isolated ABS server, root login and real persisted metadata.

```sh
npm run build:server
npm test
cd client
npm ci
npm run generate
cd ..
# Install playwright-core separately; point PLAYWRIGHT_MODULE_PATH at it if necessary.
node test/browser/plugins.e2e.cjs
```

Set `CHROME_PATH` if Chrome is not at `/opt/google/chrome/chrome`. The browser fixture requires ffmpeg and ffprobe at `/usr/bin`; it creates its own database, metadata and book fixtures in a temporary directory. It never uses a user's existing ABS database. Browser tests require permission to bind localhost and launch Chrome.

## Optional sandbox execution (Phase 7)

SDK v1 plugins may require `"runtime": "sandbox"`. The optional Docker backend verifies Linux kernel/resource restrictions, exposes only the authorized SDK gateway, and never falls back to a trusted runtime. Normal ABS needs no Docker. See [administrator setup](sdk/SANDBOX_ADMIN.md), [developer compatibility](sdk/SANDBOX_COMPATIBILITY.md), and [threat model](sdk/ISOLATION_THREAT_MODEL.md).

## Community registry preview (Phase 8)

An optional, unpublished GitHub registry adds administrator-only browsing, compatible update notifications and checksum-verified download inspection through the existing approval workflow. Community packages must declare the verified sandbox runtime; only Linux x64 is currently qualified. There is no default public feed or automatic installation/execution. See [administrator setup](sdk/REGISTRY_ADMIN.md), [format/examples](registry/README.md), [publishing](registry/PUBLISHING.md) and [moderation/security](registry/SECURITY.md).

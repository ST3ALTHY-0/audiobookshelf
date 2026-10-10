# SDK v1 starter

Copy or clone this folder, choose a new manifest UUID/name, and remove permissions/actions you do not use. SDK v1 does not require an npm package: ABS supplies the versioned context. The optional types are in sdk/index.d.ts; the complete guide is sdk/DEVELOPER_GUIDE.md.

Install the bundled example with:

```sh
node examples/install-local-plugin.cjs sdk-starter /path/to/abs/metadata
```

Set ALLOW_PLUGINS=1, restart ABS, enable sdk-starter in Settings → Plugins, then Configure its report label. Open an audiobook’s More menu. “SDK: Inspect audiobook” reads plain metadata, current-user progress and scoped config/storage. “SDK: Set audiobook subtitle” explicitly edits a subtitle with authorization, sanitization, native metadata-file persistence and item-update notifications.

Initialization registers an item-update event and a heartbeat job. They get a background context with no user authority and are disposed automatically on disable. onEnable/onDisable log with the plugin’s identity. An invalid label or missing subtitle produces a structured error in the existing UI.

The broad permission list intentionally demonstrates the SDK. A minimal read-only plugin should use only items.read, metadata.read and storage.read as needed. Grant declarations constrain SDK calls, **not trusted Node.js code**: plugins still inherit the server process’s privileges. No remote/community installation is included.

To run this same plugin in a separate process, add `"runtime": "process"` to its manifest and set `ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS=1` for administrator-reviewed code, then restart ABS. The existing SDK methods, config and actions work across IPC. The management page shows process health and a Restart button. This is failure isolation only; unreviewed community code requires a future OS/container sandbox. See [runtime documentation](../../../sdk/RUNTIME_PROTOCOL.md) and [threat model](../../../sdk/ISOLATION_THREAT_MODEL.md).

For the local ZIP workflow, ZIP this folder's `manifest.json`, `index.js` and `README.md`, then use Settings → Plugins → Install from ZIP. Inspect and approve the permissions and trusted execution; the installation stays disabled until you enable it. Updates keep the UUID/name/API version and increment the plugin version. See the [package guide](../../../sdk/PACKAGE_MANAGEMENT.md) for limits, rollback and retained configuration.

For container isolation, change the manifest runtime to `sandbox` and use the administrator ZIP review workflow. See [sandbox compatibility](../../../sdk/SANDBOX_COMPATIBILITY.md) and [host setup](../../../sdk/SANDBOX_ADMIN.md). SDK signatures remain unchanged; external network and host files are unavailable.

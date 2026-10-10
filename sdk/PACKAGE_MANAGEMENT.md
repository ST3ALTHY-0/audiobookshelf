# Local plugin packages and lifecycle management

Phase 6 supports administrator-controlled ZIP installation, updates, rollback and removal. This guide describes the local ZIP workflow. Phase 8 adds an optional [GitHub registry preview](REGISTRY_ADMIN.md) through the same pipeline; npm dependency downloads and automatic updates remain disabled. Plugin code remains trusted executable code. A same-user subprocess is not a security sandbox; the Phase 5 process trust opt-in still applies. Phase 7 adds an optional verified [container sandbox](SANDBOX_ADMIN.md); execution still requires explicit approval and never falls back when unavailable.

## Create a package

Build your plugin locally. ZIP `manifest.json`, a nonempty regular `index.js`, and the locally supplied dependencies/assets you need. The files can be at the ZIP root or inside one wrapper folder. Never include ABS config, database, credentials or library files.

```sh
cd examples/plugins/sdk-starter
zip -r /tmp/sdk-starter.zip manifest.json index.js README.md
```

Use a unique UUID, a valid semantic version, and a package name containing lowercase letters/digits/hyphens/underscores (1–64 characters, starting with a letter or digit). SDK plugins declare `apiVersion: "1"` and known permissions. Legacy CommonJS plugins remain supported, but their review requires approval of unrestricted legacy internal access. Entrypoint inspection verifies its presence and regular-file structure; exports, syntax/module compatibility and initialization are checked only when activation is explicitly requested.

ZIP32 stored/deflated entries and data descriptors are supported. Limits are 10 MiB uploaded, 32 MiB expanded, 8 MiB per file, 512 archive entries/tree nodes, 200:1 declared compression ratio, 240-character paths and 16 path segments. Manifest JSON is capped at 64 KiB. Extraction also checks actual byte counts and CRC32. ZIP64, multi-disk/encrypted archives, unsupported compression, traversal/absolute/drive/backslash paths, duplicate/case-colliding paths, file/directory collisions, symlinks/devices/setuid-like attributes and malformed local/central headers are rejected. Portable ASCII filenames are required; Windows reserved names and trailing dots/spaces are rejected. Executable file modes are not preserved.

## Install and approve

Set `ALLOW_PLUGINS=1`, sign in as administrator/root, and open Settings → Plugins → Install from ZIP. Choose a local file. Inspection shows the manifest, SDK version, resolved runtime, SHA-256 bundle fingerprint and requested permissions; it never loads the entrypoint or runs installation scripts.

Approve each permission and explicitly acknowledge trusted execution. Installation publishes the bundle in `<metadata>/plugins/<name>` and records that approval, but the plugin stays disabled. Enable it separately. A process plugin additionally needs the server operator's `ABS_PLUGIN_ALLOW_UNSANDBOXED_PROCESS=1`; package approval cannot override runtime policy. Container package activation remains unavailable; package commit refuses that backend.

Managed-package enable/restart verifies that the files, permission set and resolved runtime still match approval. Editing installed code/assets or changing its runtime invalidates that approval. Install a reviewed replacement package or reinstall after removal; do not edit managed files in place. This fingerprint is an approval binding, not an author signature or protection from malicious same-user code.

Inspection tokens belong to the authenticated administrator, expire after 15 minutes, and are invalidated by server restart or successful use. Cancel removes the staged files. There are at most two active upload bodies and eight staged inspections. Expired files are removed periodically; no staged directory participates in plugin discovery.

## Updates and rollback

Use Update from ZIP on a local plugin. Updates must retain the UUID, name and exact SDK API version, and have a newer semantic version. New permissions start unchecked and must be explicitly approved. Trust approval is required again for every replacement, even when permissions are unchanged. A stage becomes stale if the installed version or bundle changes before commit.

Configuration is preserved when declared form names/types match. Changed form structure requires an explicit Reset incompatible configuration choice; scoped storage is retained. For an enabled plugin, the manager drains active callbacks, disables it, installs the replacement, initializes it and runs its configuration validator when preserving config. A failure restores the prior bundle and plugin-record snapshot and attempts to reactivate the old version. Incoming SDK storage changes made before failed initialization are reverted with that snapshot. An in-process cleanup failure can require an ABS restart before re-enabling the restored plugin.

A disabled plugin remains disabled during update: new code is not run for a speculative test. One previous-version backup is retained. If the new code later fails on enable, use Roll back version, inspect the previous manifest, approve its permissions/trust, and commit the rollback. Rollback also supports a successful update you choose to revert. It preserves current compatible configuration/storage, with the same explicit-reset rule. The backup survives restart; another successful replacement supersedes it. Rollback never bypasses the current runtime policy.

## Uninstall and retained state

Uninstall first disables the selected plugin, cancels recovery, drains SDK work, removes listeners/jobs, and terminates its worker. It removes that plugin's local directory and previous-version backup. Development plugins outside `<metadata>/plugins` are not managed by this workflow.

Choose whether to retain configuration and scoped storage. Retained records are marked removed and disabled, with executable approval cleared; reinstalling the same UUID restores compatible configuration/storage after fresh review. Remove saved configuration deletes a retained record. Choosing not to retain state destroys only that plugin's database record. Library items and other plugins are not removed. Raw external effects/resources created by trusted plugin code cannot be undone automatically.

## API

All routes require administrator/root authentication and `ALLOW_PLUGINS=1`.

| Method/path | Request | Result |
| --- | --- | --- |
| `POST /api/plugins/packages/inspect` | Raw ZIP body, `Content-Type: application/zip`; optional `?updateId=<UUID>` | Owner-bound review token, manifest, fingerprint, runtime, permissions, compatibility and expiry |
| `POST /api/plugins/:id/rollback/inspect` | JSON/empty request | Same review shape for the retained previous version |
| `POST /api/plugins/packages/:token/commit` | `{trusted:true, approvedPermissions:[...], resetConfig?:boolean}` | Installs/updates/rolls back the inspected bytes |
| `DELETE /api/plugins/packages/:token` | None | Cancels the caller's inspection |
| `DELETE /api/plugins/:id` | `{retainConfig:boolean}` | Stops/uninstalls; optionally retains the record |

Existing list/config/action/enabled/restart APIs remain. The plugin list adds package management/approval/retention/rollback availability. Errors retain `error` plus structured `code`/optional `details`, including INVALID_PACKAGE, PACKAGE_TOO_LARGE, PACKAGE_CONFLICT, PACKAGE_BUSY, TRUST_REQUIRED, CONFIG_INCOMPATIBLE, UPDATE_ROLLED_BACK, ROLLBACK_FAILED and PACKAGE_RECOVERY_REQUIRED. Unauthorized requests are denied before ZIP parsing. The raw ZIP route bypasses the app's global multipart file parser; multipart upload is intentionally unsupported here.

## Transaction and recovery boundaries

Package mutations are serialized inside the running ABS server. Per-plugin lifecycle/action/config controls reject concurrent package changes. Stage and destination live under the same metadata filesystem; directory renames publish complete bundles atomically. A private journal stores the prior plugin record and directory before replacement/removal. Successful updates retain one committed journal/directory as the rollback backup. Backups/config snapshots contain potentially sensitive configuration; they use private server-owned permissions.

At startup, unfinished transactions are recovered before discovery, restoring prior files/data and leaving recovered plugins disabled. Committed leftovers are cleaned, while the referenced previous-version backup is retained. An invalid/unrecoverable journal stops plugin discovery and package mutations; the rest of ABS can start. Repair storage/journal problems before restarting. A live rollback failure retains its journal instead of discarding recovery data.

This is a recoverable filesystem/database workflow, not a single ACID transaction across SQLite and the filesystem. It does not roll back arbitrary library edits, network side effects or external files written by trusted code, and it does not guarantee recovery from filesystem corruption or power loss. Journal files are synced, but full filesystem durability is deployment-dependent. Run one ABS writer per metadata directory; multiple ABS processes or concurrent manual filesystem edits are unsupported. Keep ordinary ABS backups.

# Phase 6 — Native Plugin Installation and Lifecycle Management

Implemented both local ZIP installation (6A) and updates/removal/rollback (6B), preserving the existing administrator-controlled framework. No community registry, remote GitHub/URL installation, dependency download or automated update mechanism was added.

## Backend

- Administrator/feature-gated raw ZIP inspection, owner-bound staging tokens, cancellation, explicit approval/commit, previous-version rollback inspection, and uninstall APIs.
- No plugin entrypoint execution during inspection or new installation. Newly installed/reinstalled plugins are disabled; activation remains separate.
- Manifest/UUID/semantic-version/API/permission/entrypoint validation; strict ZIP header/path/type/CRC validation; declared and actual extraction limits. Traversal, symlinks, unsafe attributes, duplicate/case-colliding entries, malformed/corrupt packages and unsupported archive forms are rejected.
- Same-filesystem atomic bundle publication, serialized package mutations, per-plugin management locks, prior-directory/plugin-record journals and startup recovery before discovery. Interrupted operations restore the old package disabled.
- Updates preserve compatible configuration/storage, require fresh approval of requested permissions, and never grant new permissions implicitly. Enabled updates stop/restart cleanly and restore the old bundle/data if initialization or config validation fails.
- One previous version is retained across restart for explicit reviewed rollback, including updates made while disabled. Subsequent replacement supersedes the backup; uninstall removes it.
- Managed execution approval is bound to the bundle fingerprint, permission set and resolved runtime. File/runtime changes invalidate approval.
- Uninstall cleans lifecycle resources, terminates workers, and removes only the selected local plugin files. Administrators choose to retain config/storage for reinstall or delete the plugin record. Development plugins outside the local directory are refused.
- No Phase 6 migration, new database column, release-version change or dependency addition. State uses the existing plugin extraData column and private metadata-directory journals.

## Frontend

The Plugins page now provides Install from ZIP, manifest/runtime/fingerprint inspection, per-permission approval, explicit trust acknowledgement, installed versions, Update from ZIP, configuration-reset choice, previous-version rollback, uninstall/retention choice, retained-state deletion, package errors, and existing health/enable/disable/restart/config controls. Styles use the existing ABS components/buttons.

## Verification

Verified under Node 24 on Linux:

- Server build, targeted backend ESLint, optional SDK declarations and `git diff --check` pass.
- Nuxt client generate passes.
- **440 backend tests pass**, including 21 package tests and a new IPC-disconnect heartbeat regression. Tests use the actual API router, private SQLite plugin records, real archive extraction, private filesystem journals and both execution backends.
- Tests cover valid stored/deflated/descriptor/wrapped ZIPs, no-execution inspection, malformed manifests/APIs/IDs/versions, traversal/symlink/device/CRC/duplicate/collision attacks, upload/extraction/count/ratio limits, owner/expiry/fingerprint checks, unauthorized/disabled requests, concurrent installs, duplicate IDs, compatible config/storage, new-grant rejection, init/config/DB failure rollback, incompatible-config reset, worker uninstall/retain/reinstall/delete, persistent explicit rollback, changed-code approval rejection, container refusal, invalid-journal fail-closed behavior and interrupted replacement recovery.
- Other plugin records/files/runtimes and a library-data sentinel survive uninstall, including a plugin-local symlink to external data.
- Chrome against an isolated real ABS server passes Phases 2–5 workflows plus ZIP review/explicit approval/disabled install, process activation, configuration/action, new-permission review, update failure and automatic rollback, explicit previous-version rollback, uninstall/retain/reinstall/permanent removal, and ordinary-user upload denial. The audiobook remains available after removal.
- Separate disabled-feature Chrome check verifies normal ABS startup/login, no discovery, and unavailable plugin/list/upload APIs.

The broader tests exposed and fixed a worker IPC-disconnect/heartbeat race so worker disappearance is reported instead of throwing an uncaught exception in ABS.

## Documentation and limits

See [local package/developer/operator guide](sdk/PACKAGE_MANAGEMENT.md), [SDK developer guide](sdk/DEVELOPER_GUIDE.md) and [isolation threat model](sdk/ISOLATION_THREAT_MODEL.md).

Packages remain trusted executable code. Approval and subprocess execution do not sandbox code or constrain its OS privileges. The process trust opt-in remains required; the unimplemented container backend stays fail-closed. Package journals can contain configuration and use private server-owned permissions.

Atomic directory publication plus recovery journals are not a cross-filesystem/SQLite ACID transaction. Rollback cannot undo arbitrary library/network/external-file effects by trusted code, and full power-loss/filesystem-corruption durability is not claimed. One ABS writer per metadata directory is required; concurrent manual file changes are unsupported. Invalid recovery state blocks plugins while allowing the rest of ABS to start. Platform/security deployment testing and the future sandbox backend remain separate milestones.

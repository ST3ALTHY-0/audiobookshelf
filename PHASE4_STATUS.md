# Phase 4 — Native Plugin SDK and Developer Experience

Implemented SDK v1 for administrator-controlled, trusted in-process plugins. The public context has no raw database models/managers. Requests and snapshots use bounded plain JSON behind a separate native host adapter, allowing a future RPC implementation without redesigning the public method names. No isolated runtime, remote installer or public marketplace is included.

## Delivered

- Exact manifest `apiVersion: "1"` and known-permission checks before entrypoint execution; unsupported versions rejected without running code.
- Library/items/progress reads, book metadata reads and authorized updates, events, jobs, plugin-scoped persistent configuration/storage, action results, scoped logs and structured errors.
- Native metadata sanitization, title hooks, metadata-file persistence and socket updates. Authors/series are read-only in v1.
- Active administrator and native item/library/update permission checks; request authority expires when action/config callbacks end. Background contexts have no user authority.
- Per-activation init/onEnable/onDisable/shutdown and reverse cleanup, automatic managed timer/hook disposal, serialized callbacks and pending SDK operation draining. Cleanup still runs if disabled-state persistence fails. Failed cleanup blocks re-enable.
- Legacy context adapter preserves unversioned plugins, including the Phase 3 advanced metadata plugin. Existing frontend config/actions remain compatible.
- [Developer guide](sdk/DEVELOPER_GUIDE.md), [optional TypeScript definitions](sdk/index.d.ts), [manifest schema](sdk/manifest.schema.json) and [cloneable starter](examples/plugins/sdk-starter/README.md).

## Verification

- Backend TypeScript build and targeted ESLint passed.
- Optional SDK TypeScript declarations checked with `tsc --noEmit --skipLibCheck`.
- Full backend suite: **400 passing**, including 12 SDK tests and 3 migration tests. Native private SQLite fixtures test plain snapshots, account access, metadata sanitization/files/sockets, progress, concurrent scoped storage, version rejection, expired contexts, event/job errors and cleanup. Actual manager tests cover enable/disable hooks, partial initialization and persistence failure.
- Nuxt client generate passed.
- Chrome against an isolated real ABS instance passed Phase 2 frontend regression, Phase 3 advanced metadata regression, and Phase 4 SDK starter installation/enable/config/errors/read/write/persistence/disable. Ordinary-user administration denied. No browser page errors.

Tests used Node 24; the host's Node 26 is outside the version used for this verification. Browser artifacts/logs are temporary files under `/tmp`.

## Migration alignment

The repository baseline is v2.37.1. The historical `v2.17.7-add-plugins-table` migration was moved to `v2.37.2-add-plugins-table`, with root/client versions set to local preview `2.37.2-plugin-sdk.0`. Actual MigrationManager tests verify selection/execution from an existing v2.37.1 database, native Plugin model compatibility, preservation of unrelated records, existing prototype plugin configuration/storage, downgrade to v2.37.1 and re-upgrade, idempotence, and new-database model synchronization.

Downgrade intentionally retains the additive plugins table to preserve user data. This differs from destructive schema rollback and is documented in the migration. Upstream must assign an available release/migration version against its then-current history and repeat upgrade checks before merge. This preview does not establish compatibility with an uninspected future upstream release.

## Trust boundary

Permission declarations constrain SDK calls, not arbitrary JavaScript. Trusted plugins can still import internals, modify files/data, block the event loop or exhaust memory. Managed cleanup covers SDK-registered resources; external resources require cooperative registered disposers. A callback that never resolves can prevent graceful shutdown. Public distribution, robust process isolation, resource limits and supervision remain separate milestones.

> Phase 4 migration update: the inherited v2.17.7 migration is superseded by v2.37.2 for the local SDK preview. See [Phase 4 status](PHASE4_STATUS.md) for alignment and upgrade/downgrade test evidence. Historical notes below describe the earlier implementation.

# Phase 1 backend: audited status

The original Phase 1 completion report overstated verification. The branch is based on local Audiobookshelf v2.37.1, not v2.17.6. Phase 2 discovered that `parseSemverStrict` was absent from the modern utility module; manifest validation now uses the installed semver library.

Phase 2 also corrects rejected configuration persistence and false action results, adds administrator discovery and lifecycle endpoints, and prevents failed initialization from advertising usable actions.

Plugin execution remains inside the ABS Node.js process. Catching callback errors is **not isolation**: blocking the event loop, exhausting memory, unhandled background failures, and direct mutation of internal data remain possible. Only install explicitly trusted code. Public distribution and sandboxing are separate milestones.

New plugins are disabled by default. Enabled state is stored in the existing `extraData.enabled` JSON field. Discovery does not require disabled modules. Enable calls `init`; disable drains queued operations, calls optional `shutdown`, and runs registered `onDispose` callbacks. Cleanup failure blocks re-enable until ABS restarts. These guarantees require plugin cooperation; raw timers/listeners must be registered for cleanup.

See PHASE2_STATUS.md for current verification and PLUGIN_SYSTEM.md for the current developer contract. The original PHASE1_VERIFICATION.md is a historical report, not evidence that its listed checks ran.

The inherited v2.17.7 table migration remains a release-integration issue: existing modern databases skip that historical version. ABS model synchronization creates the new table, but a production merge needs a migration version matching the intended release and upgrade/downgrade testing.

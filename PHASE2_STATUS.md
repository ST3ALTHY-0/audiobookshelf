> Phase 4 update: local migration alignment and upgrade/downgrade tests are complete for the v2.37.1 baseline. See [Phase 4 status](PHASE4_STATUS.md). Upstream must select and verify its final release version.

# Phase 2: Frontend integration — passed

The framework now has an administrator/root plugin list with empty/missing/error states, enable/disable controls, typed manifest-driven configuration, save feedback and validation errors, and item context-menu actions with input prompts, progress and result/error dialogs.

Authentication responses supply the administrator-only feature flag. The frontend obtains plugin manifests from a protected discovery endpoint. Plugin detail routes are served on refresh; deep links return through login. The framework rejects unknown targets, restricted accounts, inaccessible items and unsupported media types at the API boundary.

New plugins are disabled by default. Discovery reads manifests without loading executable modules. `extraData.enabled` persists the administrator's intent without a new database column. Enable initializes a plugin; disable serializes with callbacks, drains pending actions and calls shutdown/disposal callbacks. Failed initialization cleans partial resources and does not expose actions; failed disposal prevents re-enable until restart.

Backend corrections include modern semver validation, rejecting false action results, rejecting unsuccessful configuration before persistence and supporting normalized configurations returned by callbacks. Configuration/prompt values are not logged by controllers.

## Evidence

- Server TypeScript build passed.
- Frontend production build and static generation passed (existing PostCSS/bundle-size warnings).
- Full backend suite passed: 378 tests at the Phase 2 gate, including actual plugin API router, SQLite persistence, permissions, error recovery, missing plugins, cleanup failure and listener/timer cleanup.
- Browser verification passed using Chrome and a real isolated ABS server with root login and an audiobook fixture: listing, enable, typed configuration save/reload, rejected-save persistence, item-menu action, action error/recovery, disable and failed initialization.
- ESLint on changed backend/test files and git diff whitespace checks passed.

Validation used Node.js 24. The host Node.js 26 runtime is incompatible with existing JWT/Mocha dependencies; no changes to unrelated dependencies were made to hide that mismatch.

## Boundaries

The failure-boundary test runs a blocking init in a disposable child and confirms it hangs until the parent kills that child. ABS itself still executes plugins in process. Exception handling cannot prevent event-loop blocking, memory exhaustion, arbitrary mutation or unregistered background work. Only trusted administrator-controlled installations are in scope.

Public distribution, sandboxing and external metadata providers remain separate milestones. The inherited historical table migration needs release-version alignment and upgrade/downgrade review before a production merge.

Phase 3 is a separate example under examples/plugins/advanced-metadata with its own installation guide, tests and verification record; it was started after the Phase 2 browser gate passed.

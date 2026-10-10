# Phase 3: Advanced metadata plugin

An independent, dependency-free plugin milestone for trusted administrator installation. It demonstrates discovery, explicit enable, persisted typed configuration, current audiobook metadata access, three custom item-menu actions, user-readable reports, error handling and cleanup.

## Install

Copy this entire directory to `<ABS metadata>/plugins/advanced-metadata`, or use the local installer from the repository root:

```sh
node examples/install-local-plugin.cjs advanced-metadata /path/to/abs/metadata
```

The installer refuses to overwrite an existing plugin. For Docker, copy into the host directory mounted as `/metadata`, or run the installer with that host path. Set `ALLOW_PLUGINS=1`, restart ABS, then sign in as an administrator/root and open Settings → Plugins. Enable advanced-metadata and Configure it. No dependency installation, network connection or API key is needed.

## Configure and run

- Require ISBN: report missing ISBNs in audits; supplied ISBNs are checked for a valid ISBN-10/ISBN-13 checksum regardless.
- Include description in reports: include up to 2,000 description characters in inspection results.
- Minimum description length: integer from 0 to 2,000.
- Report label: 1–100 characters, trimmed before persistence.

Open an audiobook’s More menu:

1. **Inspect audiobook metadata** displays title, subtitle, credits, series, year, publisher, language, identifiers, duration, genres, tags and optionally description.
2. **Audit audiobook metadata** reports missing fields, invalid identifiers, short descriptions, title whitespace and duplicate narrator credits. The prompt can turn off narrator checking for that run.
3. **Preview metadata cleanup** shows whitespace normalization and duplicate removal before any editing. This milestone reads metadata and provides a preview; applying edits or fetching external metadata is a separate extension.

The server restricts these actions to books and administrator/root users, checks the actor’s item access and supplies the authenticated user ID. Plugin failures appear in the action dialog and can be retried. Invalid config does not replace the last saved configuration.

## Developer lifecycle

`init` registers a named Book afterSave hook to invalidate reports and a bounded report cache cleared every minute. Every hook, timer and cache has a corresponding `context.onDispose` callback. Disable drains actions, unregisters the hook, clears the timer/cache and hides the actions. Re-enable initializes one fresh lifecycle. Do this before replacing/removing plugin files, then restart ABS.

Database access uses the current `libraryItemModel.getExpandedById` and expanded `item.media` Book model, including author/series associations. It does not rely on the original prototype’s old metadata object shape. See PLUGIN_SYSTEM.md at the repository root for callback contracts and APIs.

This plugin runs inside ABS and has access to its internals. Cooperative cleanup and caught callback failures are not sandboxing. Public distribution, installing arbitrary community code and process/resource isolation remain separate milestones.

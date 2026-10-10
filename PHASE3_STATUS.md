> Phase 4 update: local migration alignment and upgrade/downgrade tests are complete for the v2.37.1 baseline. See [Phase 4 status](PHASE4_STATUS.md). Upstream must select and verify its final release version.

# Phase 3: Advanced metadata example — passed

This milestone is separate from the Phase 2 framework under `examples/plugins/advanced-metadata`. It was started after Phase 2's real-browser gate passed.

## Delivered

- A local installer for the bundled trusted example, with atomic directory staging and refusal to overwrite an existing installation.
- Manifest-driven typed configuration and plugin-side validation/normalization.
- Current expanded ABS audiobook metadata access, including author/series associations.
- Administrator/root context-menu actions for metadata inspection, quality auditing and a cleanup preview.
- ISBN-10/ISBN-13 checksum validation, ASIN format checks, configurable missing-field/description checks and readable reports.
- Named metadata-hook registration, bounded cache and timer with registered disposal callbacks.
- Installation and developer instructions in the example README.

Metadata inspection/audit/cleanup preview is read-only. Applying edits and fetching external metadata are separate extensions; public plugin distribution and sandboxing remain outside these milestones.

## Verification

- Server TypeScript build and frontend static generation passed.
- Full backend suite: **385 passing** on Node.js 24, including seven separate advanced metadata example tests.
- Chrome browser check against a real isolated ABS server passed both milestones. Phase 3 used the local installer, explicitly enabled the plugin, saved/reloaded configuration, rejected invalid numeric configuration without losing saved values, read actual audiobook metadata, ran all three menu actions and disabled the plugin.
- A real ordinary-user login received 403 from the plugin discovery API and could not open the plugin-management page.
- No browser page errors were recorded for the administrator workflow.
- Changed backend/test files passed ESLint; source and example scripts passed syntax/whitespace checks.

## Run again

After building the server and generating the client, use a Node.js 24 runtime with `playwright-core` available and Chrome installed:

```sh
VERIFY_METADATA_PLUGIN=1 node test/browser/plugins.e2e.cjs
```

`PLAYWRIGHT_MODULE_PATH` can point to a separately installed playwright-core module; `CHROME_PATH` overrides the Chrome executable. The fixture creates its own temporary ABS data and never connects to an existing server. See PLUGIN_SYSTEM.md for required fixture binaries and the complete developer contract.

These milestones are working prototypes, not a production merge approval. Align the inherited plugins-table migration to the intended release and verify upgrade/downgrade behavior before merging upstream. In-process trusted plugins can still block Node, exhaust memory or modify ABS internals; cleanup depends on plugin cooperation.

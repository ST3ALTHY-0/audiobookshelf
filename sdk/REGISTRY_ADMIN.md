# Community registry administrator preview

The GitHub-backed registry is optional and **unpublished**. Do not connect an unreviewed public feed or launch the example registry publicly before security review. Normal ABS and local plugin management continue to work without registry configuration.

For a private reviewed feed, provide these explicit ABS service settings alongside [sandbox prerequisites](SANDBOX_ADMIN.md):

```sh
ALLOW_PLUGINS=1
ABS_PLUGIN_REGISTRY=1
ABS_PLUGIN_REGISTRY_URL=https://raw.githubusercontent.com/OWNER/REVIEWED-REGISTRY/REF/registry.json
ABS_PLUGIN_SANDBOX=1
ABS_PLUGIN_SANDBOX_IMAGE=sha256:<reviewed-local-image-ID>
```

There is no arbitrary-host allowlist or local-HTTP production bypass. Public GitHub raw JSON and GitHub release ZIP assets are the supported transport. No access tokens are sent; private GitHub assets requiring authentication are unsupported. Linux x64 is currently qualified for community activation; Windows/macOS/ARM are explicitly incompatible pending validation. The existing optional sandbox/trusted backends remain independently available for administrator-reviewed local plugins.

In Settings → Plugins, use Browse Plugins → Search registry to fetch a validated feed. Search names/descriptions/publishers and filter Compatible, Installed or Updates available. Entries display publisher repository, descriptions, versions, SDK/ABS/platform feedback, sandbox requirements and permission descriptions. Matching UUIDs from unrelated local installations/retained configuration show an identity conflict and cannot be replaced by registry code.

Download and review selects a version, verifies archive SHA-256 and extracts/validates it without loading code. The ordinary package review shows publisher/source and archive checksum. Explicitly approve every permission and sandbox execution before installation. New installs stay disabled. An approved update to an enabled plugin runs its new initialization and restores the previous version on failure when still eligible. Newly expanded grants are unchecked; there is no automatic permission approval.

Enable, disable, restart, health, configuration, rollback and uninstall use the existing management interface. Community code requires reachable valid registry data and verified sandbox controls for new activation, commit or rollback; failure never switches to a trusted runtime. Reviewed rollback retains publisher provenance and rejects known revoked packages. A temporary registry outage does not stop ordinary ABS or already-running plugins, but prevents new community activation/install/update. Local trusted plugin workflows remain available.

Search/refresh also observes moderation: known revoked SHA hashes are persisted locally, affected installed packages are stopped, and future review/actions/activation of those bytes are refused. There is no background poller or automatic update; refresh regularly when monitoring incidents. A pinned registry commit never receives later revocations. Delisting stops new installs/updates; explicit byte revocation is needed to mark an installed version malicious. Do not delete the ledger to bypass an incident; follow the maintainer recovery process.

SHA-256 checksums and registry publisher claims do not establish cryptographic authorship or safety. Signatures/release attestations and key rotation are future public-launch requirements. See [registry specification](../registry/SPECIFICATION.md), [publishing](../registry/PUBLISHING.md), [moderation/security](../registry/SECURITY.md) and [Phase 8 report](../PHASE8_STATUS.md).

Administrator-only APIs:

- `GET /api/plugins/registry?q=...&filter=all|compatible|updates|installed`
- `POST /api/plugins/registry/inspect` with `{ "id": "<UUID>", "version": "1.0.0" }`
- Existing `POST /api/plugins/packages/:token/commit` with explicit `trusted`, `approvedPermissions` and optional `resetConfig`; cancel/rollback/uninstall remain unchanged.

No registry endpoint accepts an arbitrary URL. Globally disabled plugins or disabled registry preview expose no discovery/download service. No database migration is required; provenance uses existing plugin extraData and the private revocation ledger lives under the metadata root.

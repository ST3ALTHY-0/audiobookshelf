# Phase 8 — community registry preview

Implemented on 2026-10-10 against the existing v2.37.1-derived plugin preview. The registry is **opt-in, empty and unpublished**. No GitHub repository/release was created or public feed launched. No production database migration, package dependency, automatic installation, automatic update or automatic activation was added.

## Delivered

- Versioned static GitHub registry format, machine-readable JSON Schema, semantic validator, empty feed and illustrative submission entry under `registry/`.
- Administrator-only registry ingestion/discovery and version inspection APIs. Search/filter on plugin, description and publisher; compatible version and update status, installed identity conflicts, sandbox/platform feedback and revoked/delisted status.
- Exact GitHub HTTPS origin/path restrictions, public-address DNS pinning per connection, explicit TLS verification, no credentials/proxies, bounded redirects/headers/body and total download deadlines. Registry redirects refused; release redirects limited to reviewed GitHub asset CDN paths.
- SHA-256 verification of ZIP bytes before the existing Phase 6 extraction/manifest inspection pipeline. Manifest identity/name/version/API/runtime/permissions must exactly match registry metadata. No code executes during download/inspection or new installation.
- Explicit package review/permission approval reused in the frontend. Community packages require `sandbox`; runtime downgrade is refused. New installations stay disabled; updates to enabled plugins require approval and use existing clean stop/config preservation/initialization/rollback behavior. Expanded grants remain unchecked.
- Persisted community provenance binds registry repository, publisher, plugin repository, UUID, version and archive SHA. Matching IDs cannot take over unrelated local plugins or their retained configuration. Registry changes are rechecked before commit/activation. Reviewed rollback preserves provenance and rejects revoked bytes.
- Bounded private monotonic revocation ledger. Observed malicious SHA hashes remain denied after relisting/removal; Browse refresh disables affected installed plugins. Known-revoked actions, activation, installation and rollback are refused. Invalid ledger/feed or unavailable registry/sandbox fails community operations closed.
- Browse Plugins frontend uses existing ABS settings styles with search, filters, descriptions/publisher links, versions, compatibility/permissions, explicit download/review actions and errors. Existing lifecycle/config/health/update/rollback/removal controls remain available.
- Publishing, ownership-challenge verification, contribution/release checklist, moderation/delisting/revocation, security threat model and future signing/key-rotation guidance.
- Community activation is explicitly unsupported outside Linux x64 until qualification. Windows/macOS Docker Desktop and ARM are displayed incompatible even if a Docker daemon is available. Trusted local plugin runtimes remain unchanged.

## Verification

| Check | Result |
| --- | --- |
| Complete backend regression suite, registry/Docker integrations unconfigured by default | 461 passing, 15 opt-in real-Docker tests pending in this invocation |
| New registry/schema/network/API/installer tests | 19 passing, including final explicit-TLS-policy verification |
| Existing Docker-enabled integration/security suite | 17 passing: 2 selection checks plus 15 actual-container tests |
| Nuxt production build/static generation | Passed |
| Server TypeScript build | Passed |
| Changed backend/test ESLint and SDK declaration check | Passed |
| Registry semantic CLI validator | Passed on the empty unpublished feed |
| `git diff --check` | Passed |
| Chrome full plugin regression and registry workflow | Passed with real Docker runtimes and controlled upstream registry/package bytes |
| Chrome ordinary ABS startup/login with plugins globally disabled | Passed; no discovery/API/registry/Docker requirement |

The registry tests cover version/schema parsing, malformed/duplicate identities and permissions, SDK/ABS/platform incompatibility, search/filter, public DNS pinning including mapped/private/reserved/mixed addresses, malicious URLs/redirects, response/timeout limits, unavailable registry, checksum tampering, package identity/runtime/permission mismatch, non-admin/global-disable refusal, sandbox unavailable, local UUID/configuration takeover, source/publisher substitution, valid disabled installation, approval and new-grant enforcement, config/storage preservation, update/rollback/provenance, revocation persistence/rollback refusal, corrupted ledger and concurrent registry request bounds. Native API routing, private SQLite Plugin records, ZIP validation, filesystem staging and transaction journals are used; Docker availability is stubbed only in the fast disabled-install tests.

Chrome uses a test-only controlled upstream fixture, with actual package bytes/checksums and the production registry/installer APIs, private ABS database/library fixtures and **real Linux Docker execution**. It verifies search/publisher/filter UI, publisher/checksum review, disabled installation and explicit enable, audiobook metadata SDK actions/configuration, newly requested permission left unchecked, successful update, failed-init rollback, observed revocation disabling/removing the running container, rollback to a non-revoked approved version and uninstall. It also passes Phases 2–7 workflows. The test fixture has no production URL-policy bypass or public publishing effect.

The real-container suite continues to exercise effective UID/seccomp/capabilities/no-new-privileges/readonly limits, host filesystem/socket/network denial, actual PID/tmpfs/native-memory pressure and OOM kill, RPC authorization, crash/loop containment, concurrent isolation, jobs/resources, restart/backoff, owner-scoped recovery and package update/rollback/uninstall. These are Linux amd64 checks, not a formal security audit.

## Scope and launch gates

SHA-256 ties downloaded bytes to a registry entry; it does not authenticate an author or establish safety. Publisher review is a documented human ownership-challenge procedure, not an implemented cryptographic identity/signature service. No signatures, attestations, trusted-key rotation or authenticated monotonic registry revisions are verified in this preview. These require a future schema/policy and independent security review before public launch.

Only Linux x64 community execution is qualified. Other platforms remain explicitly unsupported until real platform tests pass. Container/kernel/daemon compromise, authorized malicious SDK writes, stale unseen registry replay and aggregate resource budgeting remain concerns described in the security documents. There is no background update/revocation poller: newly published moderation must be observed by a request/refresh, and pinned registry commits do not receive later revocations. Running code may continue between observations. Already observed SHA revocations persist locally. A registry outage refuses new community activation/commit/rollback and does not stop ordinary ABS or already-running plugins automatically.

Supported network interoperability is deliberately narrow: public GitHub raw registry JSON and versioned GitHub release ZIPs, with only the specified release-assets CDN redirect. No private credential-bearing GitHub assets, arbitrary registry hosts, legacy CDN aliases, signed package verification or dedicated marketplace server is included. HTTPS downloader policy/streaming is tested with controlled transport; a live public registry was not provisioned or qualified by these tests. The default feed remains empty.

See [administrator setup](sdk/REGISTRY_ADMIN.md), [format/specification](registry/SPECIFICATION.md), [schema and example](registry/README.md), [publishing](registry/PUBLISHING.md), and [security/moderation and launch requirements](registry/SECURITY.md).

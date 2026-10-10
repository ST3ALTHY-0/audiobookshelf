# Registry security and moderation

Registry metadata, GitHub repositories/releases, plugin code and publisher claims are untrusted inputs. A SHA-256 checksum only ties package bytes to the currently configured registry entry. It does not authenticate the author or prove code safety. GitHub account compromise, malicious moderators, mutable releases, stale CDN content and kernel/runtime escapes remain threats.

## Trust and moderation controls

Operators explicitly select a GitHub registry repository and activate the preview; there is no built-in public feed. Registry maintainers should protect their branches, require two-person reviews, review dependency/license/permission changes, retain submission and ownership-challenge records, and publish auditable revision history. Repository ownership must match the declared publisher and release source. Avoid account/repository renames and transfer without a reviewed migration. Installed identity is bound to source repository + publisher + plugin repository + UUID; a matching UUID alone does not authorize replacement or access to retained configuration.

Schema v1 accepts only sandbox packages. Normal ABS has no Docker dependency, but community activation requires the verified optional backend. Linux x64 is the only community platform qualified by the current test run; other platforms are marked incompatible even if Docker exists. Container execution provides a stronger boundary, not a guarantee against host-kernel exploits. See [sandbox threat model](../sdk/ISOLATION_THREAT_MODEL.md).

Download controls allow exact GitHub origins/paths, validated public DNS per hop, ordinary verified TLS, no ambient credentials/proxies, bounded responses/deadlines/redirects, SHA verification, validated staged ZIPs and exact manifest agreement. No client-supplied download URL is accepted. HTTPS and checksums do not cryptographically authenticate publisher identity. No signatures/attestations are verified by this implementation. Metadata is plain escaped text; documentation links are constrained to the publisher repository.

## Review, delisting and revocation

1. Review submission identity, source, package bytes/checksum, grants, compatibility and real sandbox tests before listing. Obtain a second maintainer approval and record the immutable release/tag where possible.
2. Delist (`plugin.status: "delisted"`) to stop new registry installations/updates while investigating. Delisting alone does not declare already installed versions malicious.
3. Revoke known malicious bytes using a root `{sha256, reason}` revocation and mark the corresponding version `revoked`. Retain the root revocation permanently, including when removing the plugin entry. Do not replace assets under an existing version/checksum; publish a new fixed version.
4. Use an emergency reviewed registry PR for urgent incidents; record who approved it and why. Notify operators through established maintainer channels; this phase provides no automated messaging. Tell operators to refresh Browse Plugins, disable affected packages and inspect potential authorized metadata changes.
5. On observation, ABS records revoked hashes in a private monotonic local ledger. Search/refresh stops installed revoked plugins; new inspections, commits, activation and reviewed rollbacks to those bytes are refused. Observed hashes remain blocked after feed removal/relisting. The local ledger also blocks actions for known revoked packages.
6. A fixed new version needs ordinary review/checksum/identity/permission approval. An incorrectly revoked byte sequence requires a deliberate operator/maintainer recovery procedure; there is no automatic un-revoke. Keep the old deny record and issue a new version where possible.

No background revocation polling is implemented. Unseen revocations or stale pinned registry revisions cannot immediately stop a running plugin. Operators must choose a reviewed live reference and refresh during incidents; pinning a commit is useful for private review but does not receive future moderation. Failed registry requests never use stale cached data for new approval/activation. Already-running code is not stopped merely because a feed is temporarily unreachable. Local trust overrides are separate administrator actions; registry enforcement cannot defend against an operator deliberately replacing approved code.

Malformed local revocation state fails community operations closed. Preserve `.plugin-registry/revocations.json` in backups; uninstalling configuration does not erase known hashes. Protect it against same-user trusted code, like other ABS metadata. Ledger writes are serialized/atomic within one ABS instance; one writer per metadata root is required. It is not a cross-process transactional database or a signature log.

## Required before public launch

- Independent review of SSRF/DNS/redirect rules, staged approval/identity binding, moderator compromise/replay behavior and container boundary.
- Cryptographically signed packages or GitHub release attestations with an explicit trust store, signer/publisher binding, verification policy, expiration, key compromise/revocation, recovery and dual-signed key rotation. Use a versioned schema extension; do not treat a registry-supplied key as automatically trusted.
- Trusted maintainer/root keys or another authenticated mechanism for registry revisions/revocations, addressing replay of previously unseen stale feeds.
- Windows/macOS Docker Desktop and ARM qualification or continued explicit unsupported status; real integration/security CI.
- Maintainer incident-response ownership, immutable release policy, reproducible package checks and resource-budget/security documentation.

These are launch gates, not implemented security claims. This phase leaves the feed empty and unpublished and adds no automatic installation, execution, package signing or marketplace service.

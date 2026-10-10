# Registry format v1

A registry is UTF-8 JSON served from an explicitly configured `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/registry.json`. The controller refuses registry redirects, credentials, fragments, query strings, unsafe paths and other origins. `<ref>` is one portable branch/tag name or commit hash; slash-containing branch names are unsupported. No default public URL exists. A commit pin is appropriate during private review; a reviewed branch is necessary if operators want to receive subsequent moderator revocations without changing configuration. A pinned commit will not show later revocations.

Root fields are all required:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Integer `1`; unknown versions refused |
| `revision` | Bounded human-readable moderation revision; not a signature or trusted monotonic timestamp |
| `plugins` | At most 256 distinct plugin entries |
| `revocations` | At most 2048 `{sha256, reason}` records; deny by archive bytes regardless of listing/version |

Entries require UUID `id`, portable `name`, plain-text `description`, `publisher: {github, displayName}`, lower-case `repository: "owner/repo"`, GitHub repository `documentation` URL, `status` (`listed`/`delisted`), and 1–32 versions. IDs and names must be unique across the feed. Existing native plugin UUIDs remain the identity format; reverse-domain strings are not supported. The repository owner must match `publisher.github` and all release assets must belong to that repository. Display names and ownership declarations remain claims reviewed by moderators, not cryptographic publisher verification.

Each version requires:

| Field | Meaning |
| --- | --- |
| `version` | Valid semver, unique within entry; manifest must match exactly |
| `apiVersion` | Numeric string; only SDK `"1"` currently installable; others shown incompatible |
| `absVersion` | Valid bounded semver range for the running ABS version, e.g. `>=2.37.1 <3` |
| `runtime` | Exactly `sandbox`; package manifest must also explicitly declare `sandbox` |
| `platforms` | Declared `linux/darwin/win32` and `x64/arm64` combinations; community execution is additionally gated to validated Linux x64 in this preview |
| `permissions` | Distinct existing SDK v1 grants; exact match to package manifest |
| `url` | HTTPS GitHub release ZIP asset: `https://github.com/<declared-repository>/releases/download/<tag>/<asset>.zip` |
| `sha256` | Lowercase 64-hex SHA-256 of **ZIP bytes**, not the installer’s extracted-tree digest |
| `status` | `available` or `revoked`; version revocation also adds its SHA to the local deny ledger |

Unknown fields, malformed text, duplicates, invalid identifiers/versions, unknown grants, publisher mismatch and unsafe links reject the entire feed. UI metadata is rendered as escaped text. There are no avatar fetches, embedded HTML, remote screenshots, markdown execution, custom registries supplied by plugins or arbitrary download URLs.

Response limits are 512 KiB for registry JSON and 10 MiB for release ZIPs, with bounded headers, redirects and a 30-second total download deadline. Existing extraction limits apply after download. GitHub release redirects may lead only to the exact `release-assets.githubusercontent.com` origin and expected asset path; signed query parameters are accepted there. Legacy/other CDN hosts are refused until reviewed. DNS must resolve only to public unicast addresses, returned directly to the connecting socket; private/mapped/reserved addresses are refused. TLS verification remains enabled. No host credentials, authorization/cookies, ambient HTTP proxy or automatic decompression is used.

Registry browsing exposes compatible versions, installed identity conflicts and compatible update availability. No periodic background install/update happens. Downloads select an ID/version from a freshly validated feed, verify archive SHA, then use the ordinary Phase 6 inspection pipeline. The package must exactly match ID/name/version/SDK/runtime/permissions. Inspection executes no code. Approval and every permission remain explicit; new grants are unchecked. Commit rechecks registry identity, checksum metadata and revocation before changing files. Community enable/restart also requires reachable valid registry data and the sandbox; no offline/fallback execution is introduced.

Installed provenance binds registry repository identity, publisher, plugin repository, UUID, version and archive SHA. Changing the configured registry's branch/ref preserves source identity; changing its repository or the publisher/repository cannot automatically take over existing IDs, including retained configuration. Local/manual installations with matching UUIDs are not adopted automatically. Reviewed rollback keeps previous provenance and checks revocations.

The local `.plugin-registry/revocations.json` ledger monotonically records observed revoked hashes. Later feed removal or relisting does not clear known revocation. Browsing/searching a feed disables installed revoked versions and records their revoked status; local ledger checks reject their actions and activation. There is no background poller: a new remote revocation must first be observed by a registry request. Running plugins may continue between observations; operators must regularly refresh or disable community plugins during incidents. Known revocations cannot be undone by an old feed replay, but HTTPS/checksums alone cannot prevent replay of an unseen stale revision. Invalid/unreachable feeds refuse new review/commit/activation and leave ordinary ABS/local trusted plugins available.

# Community registry preview

This directory defines an **unpublished**, opt-in GitHub-backed community plugin registry. `registry.json` is intentionally empty. No public endpoint, production listing or community release has been launched.

- [Format specification](SPECIFICATION.md), [JSON Schema](schema-v1.json), [example/submission template](submission-template.json).
- [Publishing and contribution guide](PUBLISHING.md).
- [Security, publisher review and moderation](SECURITY.md).
- [Administrator setup](../sdk/REGISTRY_ADMIN.md).

Validate a proposed complete registry with `node registry/validate.cjs registry/registry.json`. The JSON Schema describes structure; the validator additionally enforces semantic relationships, semver ranges, publisher/repository ownership, safe URL policies, duplicate identities and permissions. The template's publisher/repository and all-zero SHA are illustrative placeholders; do not list or install that entry.

Public launch requires an independent security review, publisher signature/attestation design and platform qualification. SHA-256 verification binds downloaded bytes to an entry, not to a cryptographically authenticated author.

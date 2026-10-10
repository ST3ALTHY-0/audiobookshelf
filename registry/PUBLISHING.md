# Publishing and contributing

The registry is not public in this phase. Prepare a private proposal for maintainers; no automated repository submission/publishing or installation service is implemented.

## Package and manifest

Start with [sdk-starter](../examples/plugins/sdk-starter/README.md) and the [SDK guide](../sdk/DEVELOPER_GUIDE.md). Assign a stable UUID, choose a portable name, use semantic versions and SDK `apiVersion: "1"`, explicitly set `runtime: "sandbox"` and request only required grants. The version’s registry permission list must exactly match the manifest.

```json
{
  "id": "23e32a40-c024-4f35-9c4a-35df1cb6fc49",
  "name": "community-example",
  "version": "1.0.0",
  "apiVersion": "1",
  "runtime": "sandbox",
  "permissions": ["items.read", "metadata.read", "storage.read", "storage.write", "ui.actions"]
}
```

Include a root `manifest.json`, nonempty `index.js`, documentation/license and any vendored JS dependencies. Use the [package format/limits](../sdk/PACKAGE_MANAGEMENT.md). Exclude `.git`, development artifacts, symlinks, secrets, ABS data and unnecessary dependencies. No npm hooks or dependency download runs during inspection/install. Dependencies must work with Node 24 Alpine and the target architecture. Sandbox plugins have no external network or host filesystem access; network-dependent metadata providers need a separately reviewed future gateway.

Create a ZIP from the package directory, then compute its archive checksum:

```sh
zip -r ../plugin.zip manifest.json index.js vendor README.md LICENSE
sha256sum ../plugin.zip
# macOS: shasum -a 256 ../plugin.zip
# Windows PowerShell: Get-FileHash ../plugin.zip -Algorithm SHA256
```

Only include the files/directories that exist in your package. Preserve these exact bytes for review and release. Do not regenerate the ZIP after computing its checksum. Upload the asset to a versioned GitHub Release in the publisher's repository. Prefer immutable releases when available. The versioned browser-download URL must end in `.zip`; source archives and `latest` URL selectors are not accepted. GitHub's API exposes release asset [SHA-256 digest metadata](https://docs.github.com/en/rest/releases/assets), which moderators may cross-check, but ABS still hashes the downloaded bytes itself.

## Submission and publisher review

Copy [submission-template.json](submission-template.json), replace every placeholder and supply a real checksum. Submit a PR adding the entry/version to the reviewed registry repository. Include source tag/commit, exact release asset, supported ABS range and platform test results, permission rationale, configuration compatibility, screenshots if useful, license, dependency inventory and maintainer contact. Run `node registry/validate.cjs <complete-registry-file>`.

Publishers must demonstrate control of the declared GitHub account/organization and plugin repository through an authenticated PR plus a maintainer-requested challenge committed to that repository or its release notes. Organization submissions require an authorized repository maintainer's confirmation. Reviewers record the challenge, GitHub account identity, repository ownership, release commit and reviewer identities in the PR/audit record. A display name or self-declared `verified` field is insufficient; schema v1 contains no verification badge. Ownership transfers/renames require fresh moderation and must not silently change installed provenance.

Moderators inspect the code/package, run sandbox and SDK tests, inspect grants and dependencies, verify archive/manifest/registry agreement, check the checksum independently and obtain a second reviewer for executable releases. New permission requests require a new reviewed version and remain unapproved for existing administrators until they confirm them. Use a restricted private staging registry before any public release. Follow [moderation/security policy](SECURITY.md).

## Release checklist

- Stable UUID/name; new semver; supported SDK and realistic ABS range; compatible configuration documented.
- Sandbox runtime explicitly declared; no dependency on network/host files; lifecycle cleanup and structured errors tested.
- Package meets ZIP limits; no symlinks/traversal/secrets; dependencies/licensing reviewed.
- Requested capabilities explained and matched exactly; changes reviewed separately.
- Target platform sandbox/security tests supplied. Do not advertise Windows/macOS/ARM community support before qualification.
- Exact ZIP SHA-256 independently verified; immutable tag/release preferred; source and package contents correspond.
- Publisher ownership challenge recorded; two-reviewer approval and revocation contact available.
- Installation, configuration, action, disable/restart, update, rollback and removal tested in a private ABS instance.

Contributions should be reproducible, respectful and focused. Report vulnerabilities privately to maintainers; do not include exploit-bearing packages or user data in a public issue. No registry listing or checksum warrants safety. Public publishing remains gated on security review, publisher signatures/attestations and platform validation.

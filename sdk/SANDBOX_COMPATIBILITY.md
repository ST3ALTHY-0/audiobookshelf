# Plugin sandbox compatibility

SDK API version `1` and the existing `context.api` method signatures remain unchanged. The SDK gateway owns permissions, authenticated user/library access, configuration and scoped storage; it never exposes ABS managers, database handles, credentials or raw media files. Sandbox code may use Node built-ins only inside its own container. Host filesystem paths and server globals are unavailable.

A minimal manifest uses the existing UUID plugin ID convention:

```json
{
  "id": "23e32a40-c024-4f35-9c4a-35df1cb6fc49",
  "name": "sandbox-example",
  "version": "1.0.0",
  "apiVersion": "1",
  "runtime": "sandbox",
  "permissions": ["items.read", "metadata.read", "storage.read", "storage.write"]
}
```

These fields declare SDK compatibility, execution compatibility and requested capabilities. `container` is a compatible alias for `sandbox`. An unknown runtime, unsupported API, invalid UUID or unknown permission is rejected. Existing UUID identity and permission schema remain unchanged; reverse-domain string IDs are not accepted in this preview. Updates preserve the ID and require explicit approval for every expanded permission set.

The [starter plugin](../examples/plugins/sdk-starter/README.md) works with the sandbox after changing its manifest runtime and installing it through the review workflow. Initialization, enable, disable, cleanup, configuration updates, UI actions, errors, events, jobs, logging and scoped storage use the existing documented SDK. Actor scopes expire after the corresponding action/config request; background jobs cannot impersonate an administrator. The transport token rotates each launch and is not an ABS login credential.

Bundle JavaScript dependencies locally; no runtime npm installation, network download or postinstall runs. The image contains Node 24 on Alpine Linux. Dependencies must support that environment/architecture; native add-ons built for another OS/libc are incompatible. No external network API is supported. Metadata providers that call public services must stay in a reviewed trusted runtime until a separately designed allowlisted network gateway exists. The existing Phase 3 metadata example keeps its trusted-runtime compatibility.

Use `/tmp` for transient files and SDK storage for persistence. Code cannot modify itself, the worker or root filesystem. Scheduled native resources stop when disabled; use `context.lifecycle.onCleanup` for cooperative cleanup. Forced removal kills descendants, but cannot undo SDK operations already accepted by ABS. Do not write protocol data to stdout; use `context.log`. Ordinary console methods are discarded. Malformed/oversized output, invalid authentication or excessive message rate terminates the runtime.

Configuration/permission approval does not make an in-process or same-user subprocess plugin sandboxed. Always declare `sandbox` when container isolation is required: it fails closed even if the administrator's ordinary runtime preference is trusted execution. See [administrator setup](SANDBOX_ADMIN.md) for prerequisites, limits and platform validation boundaries.

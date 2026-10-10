const descriptions = {
  'library.read': 'Read accessible libraries during authenticated requests.',
  'items.read': 'Read audiobook and podcast item details in accessible libraries.',
  'metadata.read': 'Read item metadata in accessible libraries.',
  'metadata.write': 'Change item metadata when the requesting user is authorized to edit it.',
  'progress.read': 'Read the requesting user’s listening progress.',
  'storage.read': 'Read this plugin’s saved configuration and scoped storage.',
  'storage.write': 'Save this plugin’s configuration and scoped storage.',
  'events.subscribe': 'Receive supported ABS events, including item and library identifiers.',
  'jobs.schedule': 'Schedule background callbacks while the plugin is enabled.',
  'ui.actions': 'Expose declared actions in the ABS interface.',
  'legacy.internal': 'Unrestricted internal ABS access; only suitable for trusted in-process code.'
}
export function permissionDescription(permission) { return descriptions[permission] || 'See this plugin’s developer documentation.' }

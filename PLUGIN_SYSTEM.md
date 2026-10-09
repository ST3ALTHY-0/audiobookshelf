# AudioBookshelf Plugin System - Phase 1 Backend Documentation

## Overview

The AudioBookshelf plugin system allows extending server functionality through loadable plugins. Phase 1 implements the backend infrastructure for plugin discovery, loading, initialization, and management.

## Features

### ✓ Plugin Discovery
- Plugins are loaded from `/metadata/plugins/` directory
- Supports development plugins via `DEV_PLUGINS_PATH` environment variable
- Automatic directory scanning for plugin folders

### ✓ Manifest Validation
- **UUID Validation**: Plugin IDs must be valid UUIDs
- **Version Validation**: Plugin versions must follow semantic versioning
- **Directory Naming**: Plugin directory name must match manifest name (ensures filesystem identifiability)
- **Comprehensive Logging**: All validation errors are logged with details

### ✓ Error Isolation
- Plugin loading failures don't crash the server
- Plugin initialization failures are caught and logged
- Plugin action/config failures return errors without cascading
- Server continues normally even if all plugins fail

### ✓ Disabled by Default
- Feature requires `ALLOW_PLUGINS=1` environment variable
- No plugins load without explicit enablement
- Suitable for production (disabled) and development (enabled)

### ✓ Admin-Only Access
- All plugin management endpoints require administrator privileges
- Config retrieval, action execution, and config saving are admin-only
- Security checks on all endpoints

## Environment Variables

```bash
# Enable plugin system (default: disabled)
ALLOW_PLUGINS=1

# Optional: Path to development plugins directory
DEV_PLUGINS_PATH=/path/to/dev/plugins
```

## Plugin Structure

Each plugin is a directory containing:

```
example-plugin/
├── manifest.json          # Plugin metadata (required)
└── index.js              # Plugin code (required)
```

### manifest.json

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "example-plugin",
  "version": "1.0.0",
  "description": "Example plugin",
  "extensions": []
}
```

**Requirements:**
- `id`: Valid UUID v4
- `name`: Must match directory name exactly
- `version`: Valid semantic version (e.g., "1.0.0")
- Other fields: Optional

### index.js

```javascript
/**
 * @param {PluginContext} context
 */
async function init(context) {
  context.Logger.info('[PluginName] Initialized')
}

/**
 * @param {PluginContext} context
 * @param {string} actionName
 * @param {string} target
 * @param {Object} data
 * @returns {Promise<Object>}
 */
async function onAction(context, actionName, target, data) {
  // Handle plugin action
  return { success: true }
}

/**
 * @param {PluginContext} context
 * @param {Object} config
 * @returns {Promise<Object>}
 */
async function onConfigSave(context, config) {
  // Handle config save
  return { success: true }
}

module.exports = {
  init,           // Required
  onAction,       // Optional
  onConfigSave    // Optional
}
```

### PluginContext

Provided to plugins during initialization and method calls:

```javascript
{
  Logger,              // Logger instance for plugin logging
  Database,            // Database access (read/write)
  SocketAuthority,     // WebSocket event emission
  TaskManager,         // Long-running task management
  pluginInstance,      // Plugin database model instance
  ShareManager,        // Shared content management
  RssFeedManager,      // RSS feed management
  PodcastManager       // Podcast management
}
```

## API Endpoints

All endpoints require admin authentication.

### GET /api/plugins/:id/config

Retrieve plugin configuration.

**Request:**
```
GET /api/plugins/550e8400-e29b-41d4-a716-446655440000/config
```

**Response:**
```json
{
  "config": {}
}
```

### POST /api/plugins/:id/action

Execute plugin action.

**Request:**
```json
{
  "pluginAction": "actionName",
  "target": "targetId",
  "data": {}
}
```

**Response:**
```json
{
  "success": true,
  "data": {}
}
```

**Error Response:**
```json
{
  "error": "Error message"
}
```

### POST /api/plugins/:id/config

Save plugin configuration.

**Request:**
```json
{
  "config": {
    "setting1": "value1"
  }
}
```

**Response:**
```json
{
  "success": true
}
```

**Error Response:**
```json
{
  "error": "Error message"
}
```

## Database Schema

### plugins table

| Column | Type | Description |
|--------|------|-------------|
| id | UUID | Plugin identifier (primary key) |
| name | STRING | Plugin name |
| version | STRING | Plugin version |
| isMissing | BOOLEAN | Whether plugin is missing or invalid |
| config | JSON | Plugin configuration (persisted) |
| extraData | JSON | Additional plugin data |
| createdAt | DATE | Record creation timestamp |
| updatedAt | DATE | Record update timestamp |

## Plugin Lifecycle

### 1. Discovery
- Server scans `/metadata/plugins/` for directories
- Each directory checked for `manifest.json` and `index.js`
- DEV_PLUGINS_PATH also scanned if set

### 2. Loading
- Manifest JSON parsed and validated
- UUID, version, and directory name validated
- index.js required() into memory
- init() function verified to exist

### 3. Initialization
- PluginManager calls init() with PluginContext
- Errors are caught and logged
- Server continues even if init fails
- Database record created/updated

### 4. Runtime
- Plugin actions callable via API
- Config saveable via API
- Plugin failures don't affect server

### 5. Missing Plugins
- If plugin directory removed, marked as missing in database
- Database record retained for future reference
- Config preserved if plugin reinstalled

## Error Handling

### Manifest Validation Errors
Logged with clear messages identifying the issue:
```
[PluginManager] Manifest validation failed for plugin /path/to/plugin:
  - Invalid plugin ID: "not-uuid" is not a valid UUID
```

### Plugin Loading Errors
Logged with details about what failed:
```
[PluginManager] Error parsing manifest file for plugin /path/to/plugin: Unexpected token
```

### Plugin Initialization Errors
Caught and logged without crashing server:
```
[PluginManager] Error initializing plugin "my-plugin": Database connection failed
```

### API Errors
Returned as JSON with error messages:
```json
{
  "error": "Error executing action \"search\": Plugin not initialized"
}
```

## Development

### Creating a Test Plugin

```bash
mkdir -p /metadata/plugins/my-test-plugin
cat > /metadata/plugins/my-test-plugin/manifest.json << 'EOF'
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "name": "my-test-plugin",
  "version": "1.0.0",
  "description": "My test plugin"
}
EOF

cat > /metadata/plugins/my-test-plugin/index.js << 'EOF'
async function init(context) {
  context.Logger.info('[MyTestPlugin] Initialized')
}

module.exports = { init }
EOF
```

### Enable Plugin System

```bash
export ALLOW_PLUGINS=1
npm start
```

Check logs for:
```
[Server] Experimental plugin support enabled
[PluginManager] Plugin system initialized successfully
```

### Using DEV_PLUGINS_PATH

```bash
export ALLOW_PLUGINS=1
export DEV_PLUGINS_PATH=/home/user/my-plugins
npm start
```

Both `/metadata/plugins/` and `/home/user/my-plugins/` will be scanned.

## Migration

Run database migration via standard migration system:
```
Migration: v2.17.7-add-plugins-table
```

The migration:
- Creates `plugins` table if not exists
- Includes UUID primary key
- Includes JSON columns for config storage
- Includes timestamps

## Troubleshooting

### Plugin Not Loading
1. Check directory name matches manifest `name` field exactly
2. Verify UUID format: `550e8400-e29b-41d4-a716-446655440000`
3. Verify semantic version format: `1.0.0`
4. Check server logs for validation errors
5. Verify file permissions on plugin directory

### Plugin Actions Returning Errors
1. Check plugin was initialized successfully (check logs)
2. Verify action name in request matches plugin manifest
3. Check plugin logs for specific error messages
4. Verify required fields in request body

### Server Not Loading Plugins
1. Verify `ALLOW_PLUGINS=1` is set
2. Check `/metadata/plugins/` directory exists and is readable
3. Check server logs for plugin initialization messages
4. Verify database migration has run

## Implementation Notes

- **Disabled by Default**: Plugins are completely disabled unless `ALLOW_PLUGINS=1`
- **Error Isolation**: Plugin failures never crash the server
- **Admin Only**: All plugin operations require administrator authentication
- **Config Persistence**: Plugin config is stored in database
- **Filesystem Identifiability**: Directory name must match manifest name
- **Full Error Logging**: Comprehensive logging for debugging

## Next Phase (Frontend Integration)

Phase 2 will add:
- Web UI for plugin management
- Config UI generation from plugin manifest
- Socket.io event support
- Plugin marketplace/discovery

## Related Files

- Model: `server/models/Plugin.js`
- Manager: `server/managers/PluginManager.js`
- Controller: `server/controllers/PluginController.js`
- Migration: `server/migrations/v2.17.7-add-plugins-table.js`
- Tests: `test/server/managers/PluginManager.test.js`
- Test Plugins: `test/server/managers/plugins/`

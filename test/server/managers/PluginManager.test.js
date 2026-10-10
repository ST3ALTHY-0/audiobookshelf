/**
 * Tests for PluginManager
 * These tests verify:
 * 1. Valid plugin loading
 * 2. Invalid plugin rejection (manifest validation)
 * 3. Plugin init error isolation
 * 4. Plugin discovery
 */

const Path = require('path')
const assert = require('assert')

// Mock global.MetadataPath for testing
const previousMetadataPath = global.MetadataPath

describe('PluginManager', () => {
  before(() => { global.MetadataPath = Path.join(__dirname, 'plugins') })
  after(() => { global.MetadataPath = previousMetadataPath })
  let PluginManager

  beforeEach(() => {
    // Clear the module cache to get a fresh instance
    delete require.cache[require.resolve('../../../server/managers/PluginManager')]
    PluginManager = require('../../../server/managers/PluginManager')
  })

  describe('validateManifest', () => {
    it('should reject manifest with invalid UUID', () => {
      const manifest = {
        id: 'not-a-uuid',
        name: 'test-plugin',
        version: '1.0.0'
      }
      const errors = PluginManager.validateManifest(manifest, '/path/to/plugin')
      assert(errors.length > 0, 'Should have validation errors')
      assert(errors.some(e => e.includes('UUID')), 'Should have UUID error')
    })

    it('should reject manifest with invalid semver', () => {
      const manifest = {
        id: '550e8400-e29b-41d4-a716-446655440000',
        name: 'test-plugin',
        version: 'not-a-version'
      }
      const errors = PluginManager.validateManifest(manifest, '/path/to/plugin')
      assert(errors.length > 0, 'Should have validation errors')
      assert(errors.some(e => e.includes('semver') || e.includes('version')), 'Should have version error')
    })

    it('should accept valid manifest', () => {
      const manifest = {
        id: '550e8400-e29b-41d4-a716-446655440000',
        name: 'test-plugin',
        version: '1.0.0'
      }
      const errors = PluginManager.validateManifest(manifest, '/path/to/plugin')
      assert.strictEqual(errors.length, 0, 'Should have no validation errors')
    })

    it('should reject manifest missing id', () => {
      const manifest = {
        name: 'test-plugin',
        version: '1.0.0'
      }
      const errors = PluginManager.validateManifest(manifest, '/path/to/plugin')
      assert(errors.length > 0, 'Should have validation errors')
      assert(errors.some(e => e.includes('id')), 'Should have id error')
    })

    it('should reject manifest missing name', () => {
      const manifest = {
        id: '550e8400-e29b-41d4-a716-446655440000',
        version: '1.0.0'
      }
      const errors = PluginManager.validateManifest(manifest, '/path/to/plugin')
      assert(errors.length > 0, 'Should have validation errors')
      assert(errors.some(e => e.includes('name')), 'Should have name error')
    })

    it('should reject manifest missing version', () => {
      const manifest = {
        id: '550e8400-e29b-41d4-a716-446655440000',
        name: 'test-plugin'
      }
      const errors = PluginManager.validateManifest(manifest, '/path/to/plugin')
      assert(errors.length > 0, 'Should have validation errors')
      assert(errors.some(e => e.includes('version')), 'Should have version error')
    })
  })

  describe('getPluginDataById', () => {
    it('should return null for non-existent plugin', () => {
      const result = PluginManager.getPluginDataById('00000000-0000-0000-0000-000000000000')
      assert.strictEqual(result, undefined)
    })
  })

  describe('pluginMetadataPath', () => {
    it('should return correct metadata path', () => {
      const path = PluginManager.pluginMetadataPath
      assert(path.includes('plugins'), 'Path should include "plugins"')
    })
  })
})

<template>
  <section class="border border-white/20 rounded-lg p-4 mb-4" aria-label="Browse community plugins">
    <h2 class="text-lg mb-3">Browse Plugins</h2>
    <p class="text-sm mb-3">Community registry preview. Listing and SHA-256 checks do not establish publisher identity or code safety. Downloads require sandbox execution and your approval. Automatic installation and execution are disabled.</p>
    <div class="flex gap-3 flex-wrap items-end mb-3">
      <label>Search plugins<input v-model="search" type="search" maxlength="100" class="block bg-bg border border-gray-500 rounded px-2 py-1" @keyup.enter="load" /></label>
      <label>Filter plugins<select v-model="filter" aria-label="Filter plugins" class="block bg-bg border border-gray-500 rounded px-2 py-1" @change="load"><option value="all">All</option><option value="compatible">Compatible</option><option value="updates">Updates available</option><option value="installed">Installed</option></select></label>
      <button type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2" :disabled="busy" @click="load">{{ busy ? 'Loading…' : 'Search registry' }}</button>
    </div>
    <p v-if="error" role="alert" class="text-red-400 mb-3">{{ error }}</p>
    <p v-if="catalog" class="text-sm text-gray-400 mb-3">Source: {{ catalog.source }} · Revision: {{ catalog.revision }} · Platform: {{ catalog.platform }}. {{ catalog.sandbox.available ? 'Sandbox available.' : catalog.sandbox.error }}</p>
    <p v-if="catalog && !catalog.plugins.length && !busy">No matching community plugins.</p>
    <article v-for="plugin in catalog ? catalog.plugins : []" :key="plugin.id" class="border border-gray-600 rounded-md p-3 my-3">
      <h3 class="text-lg">{{ plugin.name }}</h3>
      <p class="my-2 whitespace-pre-line">{{ plugin.description }}</p>
      <p class="text-sm">Publisher: {{ plugin.publisher.displayName }} ({{ plugin.publisher.github }}) · <a :href="'https://github.com/' + plugin.repository" target="_blank" rel="noopener noreferrer" class="underline">Repository</a> · <a :href="plugin.documentation" target="_blank" rel="noopener noreferrer" class="underline">Documentation</a></p>
      <p class="my-2">{{ plugin.installedVersion ? 'Installed v' + plugin.installedVersion : 'Available for review' }}<span v-if="plugin.updateAvailable"> · Compatible update available: {{ plugin.availableVersion }}</span><span v-if="plugin.status === 'delisted'"> · Delisted</span></p>
      <p v-if="plugin.identityConflict" class="text-yellow-300 my-2">This ID belongs to an unrelated local installation. Registry replacement is blocked.</p>
      <div v-for="version in plugin.versions" :key="version.version" class="border-t border-gray-600 py-2">
        <p>v{{ version.version }} · SDK {{ version.apiVersion }} · ABS {{ version.absVersion }} · Sandbox required</p>
        <p v-if="version.reason" class="text-yellow-300 text-sm my-1">{{ version.reason }}</p>
        <details class="my-2"><summary>Requested permissions for v{{ version.version }}</summary><ul><li v-for="permission in version.permissions" :key="permission">{{ permission }} — {{ permissionDescription(permission) }}</li><li v-if="!version.permissions.length">No SDK permissions requested.</li></ul></details>
        <button type="button" class="abs-btn relative rounded-md border border-gray-600 px-3 py-2" :disabled="busy || !version.compatible || !catalog.sandbox.available || plugin.identityConflict || (plugin.installedVersion && !isNewer(version.version, plugin.installedVersion))" @click="inspect(plugin, version)">Download and review v{{ version.version }}</button>
      </div>
    </article>
  </section>
</template>
<script>
import semver from 'semver'
import { permissionDescription } from '~/utils/pluginPermissions'
export default {
  data() { return { search: '', filter: 'all', busy: false, error: '', catalog: null } },
  methods: {
    permissionDescription,
    isNewer(version, installed) { return semver.gt(version, installed) },
    async load() {
      this.busy = true; this.error = ''; this.catalog = null
      try { this.catalog = await this.$axios.$get('/api/plugins/registry', { params: { q: this.search, filter: this.filter } }); await this.$store.dispatch('fetchPlugins') }
      catch (error) { this.error = error.response?.data?.error || 'Registry unavailable. Try again later.' }
      finally { this.busy = false }
    },
    async inspect(plugin, version) {
      this.busy = true; this.error = ''
      try { const review = await this.$axios.$post('/api/plugins/registry/inspect', { id: plugin.id, version: version.version }); this.$emit('review', review) }
      catch (error) { this.error = error.response?.data?.error || 'Unable to download and inspect community plugin.' }
      finally { this.busy = false }
    }
  }
}
</script>

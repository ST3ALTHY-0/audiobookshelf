<template>
  <app-settings-content header-text="Plugins">
    <p class="my-4">Plugins are controlled by administrators. Newly installed plugins stay disabled until you enable them.</p>
    <p v-if="sandbox" class="text-sm text-gray-400 my-3">Sandbox: {{ sandbox.available ? 'Available — Linux container, no external network or host mounts' : sandbox.error }}. Trusted runtimes remain available for reviewed plugins.</p>
    <p v-if="message" role="status" class="my-4">{{ message }}</p>
    <p v-if="error" role="alert" class="text-red-400 my-4">{{ error }}</p>
    <button type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2 mb-4" :disabled="processing" @click="refresh">{{ processing ? 'Loading…' : 'Refresh' }}</button>
    <button type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2 mb-4 ml-2" :disabled="processing || installerOpen || !!removing" @click="openInstaller()">Install from ZIP</button>
    <plugins-package-installer v-if="installerOpen" :key="updating ? updating.id + rollback : 'install'" :plugin="updating" :rollback="rollback" :registry-review="registryReview" @busy="processing = $event" @installed="installed" @close="installerOpen = false" @refresh="reload" />
    <section v-if="removing" class="border border-white/20 rounded-lg p-4 my-4" aria-label="Uninstall plugin">
      <h2 class="text-lg mb-3">Uninstall {{ removing.manifest.name }}</h2>
      <p class="mb-3">This stops the plugin and removes its local files. Other plugins and library items are unaffected.</p>
      <label class="flex items-center gap-2 mb-3"><input v-model="retainConfig" type="checkbox" :disabled="processing || removing.package.retained" />Retain plugin configuration and storage for reinstallation</label>
      <button type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2" :disabled="processing" @click="uninstall">Confirm uninstall</button>
      <button type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2 ml-2" :disabled="processing" @click="removing = null">Cancel uninstall</button>
    </section>
    <plugins-registry-browser v-if="!installerOpen && !removing" @review="reviewCommunity" />
    <p v-if="!plugins.length && !processing">No plugins installed. Upload a trusted local plugin ZIP to begin.</p>
    <div v-for="plugin in plugins" :key="plugin.id" class="border border-white/20 rounded-lg p-4 mb-4">
      <div class="flex items-center gap-3 flex-wrap">
        <h2 class="text-lg">{{ plugin.manifest.name }}</h2>
        <span class="text-gray-400">v{{ plugin.manifest.version }}</span>
        <span role="status">{{ plugin.status }}</span>
      </div>
      <p class="my-2">{{ plugin.manifest.description }}</p>
      <p v-if="plugin.health" class="text-gray-400 text-sm mb-2">Runtime: {{ plugin.health.runtime }} · {{ plugin.health.state }}<span v-if="plugin.health.nextRestartAt"> · Restart scheduled (attempt {{ plugin.health.restartAttempts }})</span></p>
      <details class="mb-3"><summary>Requested permissions</summary><ul class="mt-2"><li v-for="permission in plugin.manifest.permissions || (plugin.apiVersion === 'legacy' ? ['Legacy unrestricted access to ABS internals'] : [])" :key="permission">{{ permission }} — {{ permissionDescription(permission) }}</li></ul></details>
      <p v-if="plugin.package && plugin.package.retained" class="text-gray-400 mb-2">Files removed; configuration and storage retained.</p>
      <p v-if="plugin.error" role="alert" class="text-red-400 mb-3">{{ plugin.error }}</p>
      <div v-if="plugin.status !== 'missing'" class="flex gap-3">
        <nuxt-link :to="`/config/plugins/${plugin.id}`" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2">Configure</nuxt-link>
        <button type="button" class="abs-btn relative rounded-md border border-gray-600 bg-primary px-4 py-2" :disabled="processing" @click="toggle(plugin)">{{ plugin.enabled || plugin.status === 'enabled' ? 'Disable' : 'Enable' }}</button>
        <button v-if="plugin.package && plugin.package.manageable" type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2" :disabled="processing || installerOpen || !!removing" @click="openInstaller(plugin)">Update from ZIP</button>
        <button v-if="plugin.package && plugin.package.manageable" type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2" :disabled="processing || installerOpen || !!removing" @click="openRemoval(plugin)">Uninstall</button>
        <button v-if="plugin.package && plugin.package.canRollback" type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2" :disabled="processing || installerOpen || !!removing" @click="openInstaller(plugin, true)">Roll back version</button>
        <button v-if="plugin.health && ['process', 'sandbox'].includes(plugin.health.runtime) && plugin.status === 'enabled'" type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2" :disabled="processing" @click="restart(plugin)">Restart</button>
      </div>
      <button v-if="plugin.package && plugin.package.retained" type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2" :disabled="processing || installerOpen || !!removing" @click="openRemoval(plugin)">Remove saved configuration</button>
    </div>
  </app-settings-content>
</template>

<script>
import { permissionDescription } from '~/utils/pluginPermissions'
export default {
  async asyncData({ store, redirect, route }) {
    if (!store.state.user.user) return redirect(`/login?redirect=${encodeURIComponent(route.fullPath)}`)
    if (!store.getters['user/getIsAdminOrUp'] || !store.state.pluginsEnabled) return redirect('/config')
    try { await store.dispatch('fetchPlugins'); return { error: '' } }
    catch (error) { return { error: 'Unable to load plugins. Use Refresh to try again.' } }
  },
  data() { return { error: '', message: '', processing: false, installerOpen: false, updating: null, rollback: false, removing: null, retainConfig: true, registryReview: null } },
  computed: { plugins() { return this.$store.state.plugins }, sandbox() { return this.$store.state.pluginSandbox } },
  methods: {
    permissionDescription,
    reviewCommunity(review) { this.registryReview = review; this.rollback = false; this.updating = this.plugins.find(plugin => plugin.id === review.manifest.id && !plugin.package.retained) || null; this.installerOpen = true; this.error = ''; this.message = '' },
    openInstaller(plugin = null, rollback = false) { this.registryReview = null; this.rollback = rollback; this.updating = plugin; this.installerOpen = true; this.message = ''; this.error = '' },
    openRemoval(plugin) { this.removing = plugin; this.retainConfig = !plugin.package.retained; this.error = ''; this.message = '' },
    async reload() { await this.$store.dispatch('fetchPlugins').catch(() => {}) },
    async installed(result) { this.installerOpen = false; this.updating = null; this.message = result.message; await this.reload() },
    async uninstall() {
      this.processing = true; this.error = ''
      try {
        const result = await this.$axios.$delete(`/api/plugins/${this.removing.id}`, { data: { retainConfig: this.retainConfig } })
        this.message = result.retainedConfig ? 'Plugin uninstalled; configuration and storage retained.' : 'Plugin uninstalled; configuration and storage removed.'
        this.removing = null
        await this.reload()
      } catch (error) { this.error = error.response?.data?.error || 'Unable to uninstall plugin.' }
      finally { this.processing = false }
    },
    async refresh() {
      this.processing = true
      this.error = ''
      try { await this.$store.dispatch('fetchPlugins') }
      catch (error) { this.error = 'Unable to load plugins. Use Refresh to try again.' }
      finally { this.processing = false }
    },
    async restart(plugin) {
      this.processing = true
      this.error = ''
      try {
        await this.$axios.$post(`/api/plugins/${plugin.id}/restart`)
        await this.$store.dispatch('fetchPlugins')
      } catch (error) {
        this.error = error.response?.data?.error || 'Unable to restart plugin.'
        await this.$store.dispatch('fetchPlugins').catch(() => {})
      } finally { this.processing = false }
    },
    async toggle(plugin) {
      this.processing = true
      this.error = ''
      try {
        await this.$axios.$post(`/api/plugins/${plugin.id}/enabled`, { enabled: !(plugin.enabled || plugin.status === 'enabled') })
        await this.$store.dispatch('fetchPlugins')
      } catch (error) {
        this.error = error.response?.data?.error || 'Unable to change plugin status.'
        await this.$store.dispatch('fetchPlugins').catch(() => {})
      } finally { this.processing = false }
    }
  }
}
</script>

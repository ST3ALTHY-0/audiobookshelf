<template>
  <app-settings-content :header-text="`Plugin: ${plugin.manifest.name}`">
    <nuxt-link to="/config/plugins" class="inline-block underline my-4">Back to plugins</nuxt-link>
    <p class="mb-4">{{ plugin.manifest.config && plugin.manifest.config.description }}</p>
    <p v-if="plugin.status !== 'enabled'" class="mb-4">Enable this plugin from the plugins page before saving configuration.</p>
    <p v-if="error" role="alert" class="text-red-400 mb-4">{{ error }}</p>
    <p v-if="saved" role="status" class="mb-4">Configuration saved.</p>
    <form @submit.prevent="save">
      <plugins-fields v-model="values" :fields="fields" prefix="plugin-config" :disabled="processing || !configLoaded || plugin.status !== 'enabled'" />
      <p v-if="!fields.length" class="mb-4">This plugin has no configuration fields.</p>
      <button v-if="fields.length" type="submit" class="abs-btn relative rounded-md border border-gray-600 bg-primary px-4 py-2" :disabled="processing || !configLoaded || plugin.status !== 'enabled'">{{ processing ? 'Saving…' : 'Save' }}</button>
    </form>
  </app-settings-content>
</template>

<script>
export default {
  async asyncData({ store, redirect, params, app, route }) {
    if (!store.state.user.user) return redirect(`/login?redirect=${encodeURIComponent(route.fullPath)}`)
    if (!store.getters['user/getIsAdminOrUp'] || !store.state.pluginsEnabled) return redirect('/config')
    let plugins
    try { plugins = await store.dispatch('fetchPlugins') }
    catch (error) { return { plugin: { manifest: { name: 'Unavailable' } }, values: {}, error: 'Unable to load this plugin. Return to plugins and try again.' } }
    const plugin = plugins.find((entry) => entry.id === params.id && entry.status !== 'missing')
    if (!plugin) return redirect('/config/plugins')
    try {
      const response = await app.$axios.$get(`/api/plugins/${params.id}/config`)
      const values = { ...response.config }
      ;(plugin.manifest.config?.formFields || []).forEach((field) => { values[field.name] = response.config[field.name] ?? field.default ?? (field.type === 'checkbox' ? false : '') })
      return { plugin, values, configLoaded: true, error: '' }
    } catch (error) { return { plugin, values: {}, error: 'Unable to load configuration. Return to plugins and try again.' } }
  },
  data() { return { plugin: { manifest: {} }, values: {}, processing: false, configLoaded: false, saved: false, error: '' } },
  computed: { fields() { return this.plugin.manifest.config?.formFields || [] } },
  methods: {
    async save() {
      if (this.processing || !this.configLoaded || this.plugin.status !== 'enabled') return
      this.processing = true
      this.error = ''
      this.saved = false
      try {
        await this.$axios.$post(`/api/plugins/${this.plugin.id}/config`, { config: this.values })
        const response = await this.$axios.$get(`/api/plugins/${this.plugin.id}/config`)
        this.values = response.config
        this.saved = true
      } catch (error) { this.error = error.response?.data?.error || 'Unable to save configuration. Please try again.' }
      finally { this.processing = false }
    }
  }
}
</script>

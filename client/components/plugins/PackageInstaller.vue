<template>
  <section class="border border-white/20 rounded-lg p-4 my-4" aria-label="Plugin package review">
    <h2 class="text-lg mb-3">{{ registryReview ? `Review community plugin ${registryReview.manifest.name}` : rollback ? `Roll back ${plugin.manifest.name}` : plugin ? `Update ${plugin.manifest.name}` : 'Install from ZIP' }}</h2>
    <p class="text-sm mb-3">Inspection does not execute code. Installation leaves new plugins disabled. An enabled plugin restarts after an approved update; a failed update restores its previous version.</p>
    <label v-if="!rollback && !registryReview" for="plugin-package-file" class="block mb-2">Plugin ZIP</label>
    <input v-if="!rollback && !registryReview" id="plugin-package-file" type="file" accept=".zip,application/zip" :disabled="busy" @change="inspect" />
    <p v-if="busy" role="status" class="my-3">Processing package…</p>
    <p v-if="error" role="alert" class="text-red-400 my-3">{{ error }}</p>
    <div v-if="review" class="my-4">
      <dl class="grid grid-cols-2 gap-2 mb-3">
        <dt>Name</dt><dd>{{ review.manifest.name }}</dd>
        <dt>Version</dt><dd>{{ review.manifest.version }}</dd>
        <dt>Plugin ID</dt><dd class="break-all">{{ review.manifest.id }}</dd>
        <dt>SDK API</dt><dd>{{ review.manifest.apiVersion || 'Legacy unrestricted internal context' }}</dd>
        <dt>Runtime</dt><dd>{{ review.runtime }}</dd>
        <dt>SHA-256</dt><dd class="break-all text-xs">{{ review.digest }}</dd>
      </dl>
      <p v-if="review.registry" class="text-sm my-3">Publisher: {{ review.registry.publisherName || review.registry.publisher }} ({{ review.registry.publisher }}). Source: {{ review.registry.source }}. ZIP SHA-256: <span class="break-all">{{ review.registry.sha256 }}</span>. Registry listing and checksums do not prove publisher identity or code safety; signatures are not verified in this preview.</p>
      <details class="mb-3"><summary>View manifest</summary><pre class="whitespace-pre-wrap break-all text-xs mt-2">{{ manifestText }}</pre></details>
      <p class="mb-2">Approve each requested permission:</p>
      <p v-if="!review.requestedPermissions.length" class="text-gray-400 mb-2">No SDK permissions requested.</p>
      <label v-for="permission in review.requestedPermissions" :key="permission" class="flex items-center gap-2 my-2">
        <input v-model="approvedPermissions" type="checkbox" :value="permission" :disabled="busy" />
        <span>{{ permission === 'legacy.internal' ? 'Legacy unrestricted access to ABS internals' : permission }}<span v-if="plugin && review.addedPermissions.includes(permission)" class="text-yellow-300"> (new permission)</span><small class="block text-gray-400">{{ permissionDescription(permission) }}</small></span>
      </label>
      <label v-if="!review.configCompatible" class="flex items-center gap-2 my-3">
        <input v-model="resetConfig" type="checkbox" :disabled="busy" />
        <span>Reset incompatible configuration (plugin storage is retained)</span>
      </label>
      <p v-if="review.runtime !== 'sandbox'" class="text-sm my-3">Plugin code is trusted executable code with server privileges. A separate Node process provides failure isolation and still has OS filesystem and network access.</p>
      <p v-if="review.runtime === 'sandbox'" class="text-sm my-3">Sandbox execution requires verified Linux container restrictions. No ABS files or container sockets are mounted, and external networking is disabled. Containers share a kernel and cannot eliminate every escape risk. If unavailable, execution is refused.</p>
      <label class="flex items-start gap-2 my-3">
        <input v-model="trusted" type="checkbox" :disabled="busy" />
        <span>{{ review.runtime === 'sandbox' ? 'I reviewed this package and approve restricted sandbox execution with the permissions selected above.' : 'I reviewed this package and approve trusted execution with ABS server privileges.' }}</span>
      </label>
      <button type="button" class="abs-btn relative rounded-md border border-gray-600 bg-primary px-4 py-2" :disabled="busy || !approved" @click="commit">{{ rollback ? 'Approve rollback' : plugin ? 'Approve update' : 'Approve installation' }}</button>
    </div>
    <button type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2 mt-3" :disabled="busy" @click="cancel">Cancel package</button>
  </section>
</template>
<script>
import { permissionDescription } from '~/utils/pluginPermissions'
export default {
  props: { plugin: { type: Object, default: null }, rollback: { type: Boolean, default: false }, registryReview: { type: Object, default: null } },
  data() { return { review: null, error: '', busy: false, trusted: false, resetConfig: false, approvedPermissions: [] } },
  computed: {
    manifestText() { return JSON.stringify(this.review?.manifest || {}, null, 2) },
    approved() { return this.trusted && this.review && this.review.requestedPermissions.every(permission => this.approvedPermissions.includes(permission)) && (this.review.configCompatible || this.resetConfig) }
  },
  async mounted() {
    if (this.registryReview) { this.review = this.registryReview; this.approvedPermissions = this.review.requestedPermissions.filter(permission => this.review.previouslyApprovedPermissions.includes(permission)); return }
    if (!this.rollback) return
    this.setBusy(true)
    try {
      this.review = await this.$axios.$post(`/api/plugins/${this.plugin.id}/rollback/inspect`)
      this.approvedPermissions = this.review.requestedPermissions.filter(permission => this.review.previouslyApprovedPermissions.includes(permission))
    } catch (error) { this.error = error.response?.data?.error || 'Unable to inspect previous version.' }
    finally { this.setBusy(false) }
  },
  methods: {
    permissionDescription,
    setBusy(value) { this.busy = value; this.$emit('busy', value) },
    async discard() { if (this.review) await this.$axios.$delete(`/api/plugins/packages/${this.review.token}`).catch(() => {}); this.review = null },
    async inspect(event) {
      this.setBusy(true); this.error = ''; this.trusted = false; this.resetConfig = false; this.approvedPermissions = []
      try {
        await this.discard()
        const file = event.target.files[0]
        if (!file) return
        if (file.size > 10 * 1024 * 1024) throw new Error('ZIP exceeds 10 MiB upload limit')
        const query = this.plugin ? `?updateId=${encodeURIComponent(this.plugin.id)}` : ''
        this.review = await this.$axios.$post(`/api/plugins/packages/inspect${query}`, file, { headers: { 'Content-Type': 'application/zip' } })
        this.approvedPermissions = this.plugin ? this.review.requestedPermissions.filter(permission => this.review.previouslyApprovedPermissions.includes(permission)) : []
      } catch (error) { this.error = error.response?.data?.error || error.message || 'Unable to inspect package.' }
      finally { this.setBusy(false) }
    },
    async commit() {
      this.setBusy(true); this.error = ''
      try {
        const result = await this.$axios.$post(`/api/plugins/packages/${this.review.token}/commit`, { trusted: this.trusted, approvedPermissions: this.approvedPermissions, resetConfig: this.resetConfig })
        this.review = null
        this.$emit('installed', result)
      } catch (error) {
        this.error = error.response?.data?.error || 'Unable to install package.'
        if (['UPDATE_ROLLED_BACK', 'NOT_FOUND'].includes(error.response?.data?.code)) this.review = null
        this.$emit('refresh')
      } finally { this.setBusy(false) }
    },
    async cancel() { this.setBusy(true); try { await this.discard(); this.$emit('close') } finally { this.setBusy(false) } }
  }
}
</script>

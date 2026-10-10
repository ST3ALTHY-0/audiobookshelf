<template>
  <div class="fixed inset-0 z-60 bg-black/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="plugin-action-title" @keydown.esc="close" @keydown.tab="trapFocus">
    <form class="bg-bg text-white border border-white/20 rounded-lg p-6 w-full max-w-lg max-h-[85vh] overflow-y-auto" @submit.prevent="run">
      <h2 id="plugin-action-title" class="text-xl mb-4">{{ action.extension.label }}</h2>
      <p v-if="action.extension.prompt" class="mb-4">{{ action.extension.prompt.message }}</p>
      <plugins-fields v-model="values" :fields="fields" prefix="plugin-action" :disabled="processing" />
      <p v-if="error" role="alert" class="text-red-400 mb-4">{{ error }}</p>
      <div v-if="result" role="status" class="mb-4">
        <p>{{ result.message || 'Action completed successfully.' }}</p>
        <dl v-if="result.details" class="mt-3">
          <div v-for="detail in result.details" :key="detail.label" class="mb-2">
            <dt class="text-gray-400">{{ detail.label }}</dt>
            <dd class="break-words">{{ detail.value }}</dd>
          </div>
        </dl>
      </div>
      <div class="flex justify-end gap-3">
        <button ref="closeButton" type="button" class="abs-btn relative rounded-md border border-gray-600 px-4 py-2" :disabled="processing" @click="close">Close</button>
        <button type="submit" class="abs-btn relative rounded-md border border-gray-600 bg-primary px-4 py-2" :disabled="processing">{{ processing ? 'Running…' : 'Run action' }}</button>
      </div>
    </form>
  </div>
</template>

<script>
export default {
  props: { action: { type: Object, required: true }, itemId: { type: String, required: true } },
  data() { return { values: {}, processing: false, error: '', result: null, previousFocus: null } },
  computed: { fields() { return this.action.extension.prompt?.formFields || [] } },
  methods: {
    close() { if (!this.processing) this.$emit('close') },
    trapFocus(event) {
      const elements = Array.from(this.$el.querySelectorAll('button:not(:disabled), input:not(:disabled)'))
      const first = elements[0]
      const last = elements[elements.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    },
    async run() {
      if (this.processing) return
      this.processing = true
      this.error = ''
      this.result = null
      try {
        const response = await this.$axios.$post(`/api/plugins/${this.action.pluginId}/action`, {
          pluginAction: this.action.extension.name,
          target: this.action.extension.target,
          data: { entityId: this.itemId, entityType: 'libraryItem', promptData: this.values }
        })
        this.result = response.data && typeof response.data === 'object' ? response.data : { message: 'Action completed successfully.' }
      } catch (error) {
        this.error = error.response?.data?.error || 'Unable to run the plugin action. Please try again.'
      } finally { this.processing = false }
    }
  },
  mounted() {
    this.previousFocus = document.activeElement
    this.fields.forEach((field) => { this.$set(this.values, field.name, field.default ?? (field.type === 'checkbox' ? false : '')) })
    this.$refs.closeButton.focus()
  },
  beforeDestroy() { this.previousFocus?.focus() }
}
</script>

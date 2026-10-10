<template>
  <div>
    <div v-for="field in fields" :key="field.name" class="mb-4">
      <label :for="`${prefix}-${field.name}`" class="block mb-1">{{ field.label }}</label>
      <input v-if="field.type === 'checkbox'" :id="`${prefix}-${field.name}`" type="checkbox" :checked="!!value[field.name]" :disabled="disabled" :required="!!field.required" @change="update(field.name, $event.target.checked)" />
      <input v-else :id="`${prefix}-${field.name}`" :type="field.type" :value="value[field.name] == null ? '' : value[field.name]" :placeholder="field.placeholder" :required="!!field.required" :min="field.min" :max="field.max" :step="field.type === 'number' ? 'any' : undefined" :disabled="disabled" class="w-full rounded-md border border-white/20 bg-bg p-2 text-white" @input="update(field.name, field.type === 'number' && $event.target.value !== '' ? Number($event.target.value) : $event.target.value)" />
    </div>
  </div>
</template>

<script>
export default {
  props: {
    fields: { type: Array, default: () => [] },
    value: { type: Object, default: () => ({}) },
    prefix: { type: String, default: 'plugin' },
    disabled: Boolean
  },
  methods: {
    update(name, value) {
      this.$emit('input', { ...this.value, [name]: value })
    }
  }
}
</script>

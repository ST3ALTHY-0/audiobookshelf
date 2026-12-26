<template>
  <nuxt-link
    v-if="entry"
    :to="path"
    :aria-label="entry.label"
    :title="entry.label"
    class="flex items-center justify-center relative"
    :class="[
      mobile ? 'grow h-full' : 'w-full h-20 flex-col border-b border-primary/70 hover:bg-primary',
      active ? 'bg-primary/80' : mobile ? 'bg-primary/40' : 'bg-bg/60'
    ]"
  >
    <span aria-hidden="true" class="material-symbols" :class="mobile ? 'text-lg' : 'text-2xl'">{{ entry.icon }}</span>
    <span v-if="!mobile" class="pt-1.5 text-sm leading-4">{{ entry.label }}</span>
    <span v-if="active && !mobile" class="absolute left-0 top-0 h-full w-0.5 bg-yellow-400" />
  </nuxt-link>
</template>
<script>
export default {
  props: { mobile: Boolean },
  computed: {
    entry() {
      return this.$store.state.libraries.readerPage
    },
    path() {
      return `/library/${this.$store.state.libraries.currentLibraryId}/plugins/${this.entry.slug}`
    },
    active() {
      return this.$route.path === this.path
    }
  }
}
</script>

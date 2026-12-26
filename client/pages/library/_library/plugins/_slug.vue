<template>
  <div class="page" :class="{ streaming: $store.state.streamLibraryItem }">
    <app-book-shelf-toolbar is-home />
    <div id="bookshelf" class="w-full h-full overflow-y-auto px-1 md:px-4 py-4">
      <plugins-reader-shelves v-if="available" :key="libraryId" :library="libraryId" dedicated />
    </div>
  </div>
</template>
<script>
export default {
  async asyncData({ store, params, redirect }) {
    const data = await store.dispatch('libraries/fetch', params.library)
    if (!data) return redirect('/')
    return { libraryId: params.library, available: data.readerPage?.slug === params.slug }
  },
  watch: {
    available: 'checkAvailability'
  },
  mounted() {
    this.checkAvailability()
  },
  methods: {
    // Let ABS finish restoring the login route before replacing a disabled plugin page.
    checkAvailability() {
      if (!this.available) this.$router.replace('/library/' + this.libraryId)
    }
  }
}
</script>

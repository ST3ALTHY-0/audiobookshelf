<template>
  <section v-if="result || dedicated" class="px-4 py-3 text-sm" aria-label="Discovery" :aria-busy="busy">
    <button v-if="failed" @click="load()">Discovery unavailable · Retry</button>
    <p v-else-if="!result" role="status">{{ busy ? 'Loading recommendations…' : 'Recommendations unavailable' }}</p>
    <template v-else>
      <div class="flex flex-wrap items-center justify-between gap-x-2">
        <h1 v-if="dedicated" class="text-2xl font-semibold">{{ (entry && entry.label) || 'Discover' }}</h1>
        <h2 v-else class="text-lg font-semibold">
          {{ (result.shelves[0] && result.shelves[0].label) || (page === 'series' ? 'Similar series' : page === 'book' ? 'Similar books' : 'Recommended for you') }}
        </h2>
        <div class="flex items-center ml-auto shrink-0" role="group" aria-label="Recommendation controls">
          <nuxt-link v-if="!dedicated && entry" :to="path + '?focus=search'" title="Search Discover" aria-label="Search Discover" class="reader-link"
            ><span class="material-symbols" aria-hidden="true">search</span></nuxt-link
          >
          <ui-icon-btn
            icon="refresh"
            aria-label="Refresh recommendations"
            title="Refresh recommendations"
            borderless
            :loading="busy"
            @click="load('refresh')"
          />
          <ui-icon-btn
            icon="tune"
            aria-label="Recommendation preferences"
            title="Recommendation preferences"
            borderless
            :aria-expanded="open"
            @click="open = !open"
          />
          <nuxt-link v-if="!dedicated && entry" :to="path" class="reader-link" :title="entry.label" :aria-label="entry.label"
            ><span class="material-symbols" aria-hidden="true">{{ entry.icon }}</span></nuxt-link
          >
        </div>
      </div>
      <form v-if="dedicated" role="search" class="flex gap-2 py-4" @submit.prevent="search(draft)">
        <input
          ref="search"
          v-model="draft"
          type="search"
          maxlength="240"
          aria-label="Search recommendations"
          placeholder="Try dark fantasy with political intrigue"
          class="bg-primary rounded px-3 py-2 flex-1 min-w-0"
          @keydown.esc="search('')"
        />
        <button class="bg-primary rounded px-3" :disabled="busy">Find</button>
      </form>
      <button v-if="query" class="underline mb-3" :disabled="busy" @click="search('')">Back to recommendations</button>
      <form v-if="open" class="flex flex-wrap gap-4 py-4" @submit.prevent="load('save')">
        <label><input v-model="prefs.personal" type="checkbox" /> Personalize</label>
        <label><input v-model="prefs.seriesFirst" type="checkbox" /> Series first</label>
        <label v-if="result.aiAvailable"
          ><input v-model="prefs.ai" type="checkbox" /> Send query, interest and candidate keywords to server-configured AI</label
        >
        <label>Exploration {{ prefs.diversity }} <input v-model.number="prefs.diversity" type="range" min="0" max="4" /></label>
        <label v-for="k in ['home', 'book', 'series']" :key="k"
          >Completed · {{ k }}
          <select v-model="prefs[k]" class="bg-primary">
            <option>include</option>
            <option>reduce</option>
            <option>exclude</option>
          </select></label
        >
        <label>Refresh every <input v-model.number="prefs.hours" type="number" min="1" max="720" class="bg-primary w-16 rounded px-1" /> hours</label>
        <fieldset v-if="result.sections" class="flex flex-wrap gap-3 w-full">
          <legend class="font-semibold mb-1">Discover sections</legend>
          <label v-for="(label, key) in result.sections" :key="key"
            ><input type="checkbox" :checked="!prefs.hidden.includes(key)" @change="toggleSection(key)" /> {{ label }}</label
          >
        </fieldset>
        <button type="submit" class="underline">Save</button>
        <button type="button" @click="load('restore')">Restore dismissals</button>
        <button type="button" @click="reset">Reset preferences and feedback</button>
        <details v-if="result.status" class="w-full">
          <summary class="cursor-pointer font-semibold">Administration and diagnostics</summary>
          <div class="flex flex-wrap gap-4 py-3">
            <button type="button" @click="load('reindex')">Restart catalog reconciliation</button>
            <template v-if="result.status">
              <button type="button" @click="load()">Update statistics</button>
              <div class="w-full" v-if="result.status.details">
                Library · {{ result.status.indexed }} / {{ result.status.details.catalogBooks }} book records · {{ result.status.details.indexedSeries }} /
                {{ result.status.details.catalogSeries }} series
                <p>
                  Server · {{ result.status.details.scanned }} scanned since activation · {{ result.status.details.rate }} books/s average ·
                  {{ result.status.details.active.join(', ') || 'No provider calls active' }}
                </p>
              </div>
              <button v-if="source" type="button" @click="load('repair')">Reindex this {{ page }}</button>
              <button type="button" @click="load('retry')">Retry failed jobs</button>
              <button type="button" @click="load('clearCache')">Clear candidate cache</button>
              <button
                type="button"
                @click="
                  inspect = !inspect
                  load()
                "
              >
                Toggle ranking trace
              </button>
              <label><input v-model="conventional" type="checkbox" @change="load()" /> Compare without AI</label>
              <div class="w-full">
                {{ result.status.embedded }} embedded · {{ Math.round(result.status.bytes / 1048576) }} MiB across all libraries
                <p v-for="job in result.status.pending" :key="job.kind">{{ job.kind }} · {{ job.n }} scheduled · {{ job.failed }} retrying</p>
              </div>
              <pre v-if="result.diagnostics" class="w-full overflow-auto text-xs" style="max-height: 18rem" tabindex="0">{{
                JSON.stringify(result.diagnostics, null, 2)
              }}</pre>
            </template>
            <small v-if="result.status"
              >{{ result.status.indexed }} indexed {{ result.status.paused ? '· paused' : '' }} {{ result.status.indexError ? '· indexing failed' : '' }}
              {{ result.status.providerError ? '· metadata lookup failed' : '' }} {{ result.status.aiError ? '· AI unavailable' : '' }}</small
            >
          </div>
        </details>
      </form>
      <p v-if="!result.shelves.length" role="status">
        {{ query ? 'No matches. Try another title or topic.' : 'No matches yet. Try refreshing after indexing.' }}
      </p>
      <div v-for="(s, index) in result.shelves" :key="s.label" class="mt-3">
        <h2 v-if="dedicated || index" class="text-lg font-semibold">{{ s.label }}</h2>
        <div tabindex="0" :aria-label="s.label" class="flex gap-4 overflow-x-auto py-3">
          <article v-for="x in s.items" :key="x.card.id" class="flex-none w-32">
            <nuxt-link :to="x.series ? '/library/' + library + '/series/' + x.series.id : '/item/' + x.card.id">
              <covers-book-cover :library-item="x.card" :width="128" :book-cover-aspect-ratio="1" />
              <span class="block truncate mt-1">{{ x.series ? x.series.name : x.card.media.metadata.title }}</span>
            </nuxt-link>
            <nuxt-link v-if="x.series" class="block truncate text-xs underline" :to="'/item/' + x.card.id">{{ x.card.media.metadata.title }}</nuxt-link>
            <details class="text-xs mt-1">
              <summary class="cursor-pointer">Why this? · Feedback</summary>
              <p>{{ x.reason }}</p>
              <button v-for="a in ['like', 'dislike', 'dismiss']" :key="a" class="mr-2 underline py-2" @click="load(a, x.card.id)">{{ a }} book</button>
            </details>
          </article>
        </div>
      </div>
    </template>
  </section>
</template>
<script>
export default {
  props: { dedicated: Boolean, library: String, page: { type: String, default: 'home' }, source: String },
  data: () => ({ draft: '', inspect: false, conventional: false, query: '', busy: false, result: null, failed: false, prefs: {}, open: false }),
  computed: {
    entry() {
      return this.$store.state.libraries.readerPage
    },
    path() {
      return '/library/' + this.library + '/plugins/' + this.entry.slug
    }
  },
  mounted() {
    this.load()
  },
  methods: {
    toggleSection(key) {
      const hidden = this.prefs.hidden
      this.prefs.hidden = hidden.includes(key) ? hidden.filter((k) => k !== key) : [...hidden, key]
    },
    search(text) {
      if (this.busy) return
      this.query = this.draft = text.trim()
      this.load()
    },
    reset() {
      if (window.confirm('Clear discovery settings and feedback for this library? ABS listening history is preserved.')) this.load('reset')
    },
    async load(action, item) {
      if (this.busy) return
      this.busy = true
      try {
        this.result = await this.$axios.$post('/api/libraries/' + this.library + '/plugin-shelves', {
          dedicated: this.dedicated,
          page: this.page,
          id: this.source,
          dashboard: this.open,
          inspect: this.inspect,
          conventional: this.conventional,
          query: this.query,
          action,
          item,
          settings: this.prefs
        })
        if (!this.result && this.dedicated) {
          this.$store.commit('libraries/setReaderPage', null)
          this.$router.replace('/library/' + this.library)
          return
        }
        if (this.result && (!this.open || ['save', 'reset'].includes(action) || !this.prefs.hidden)) this.prefs = { hidden: [], ...this.result.settings }
        if (this.dedicated && this.$route.query.focus === 'search' && !this.focused) {
          this.focused = true
          this.$nextTick(() => this.$refs.search?.focus())
        }
        this.failed = false
      } catch {
        this.failed = true
      } finally {
        this.busy = false
      }
    }
  }
}
</script>

<style scoped>
.reader-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 0.375rem;
}
.reader-link:hover {
  background: rgba(127, 127, 127, 0.18);
}
</style>

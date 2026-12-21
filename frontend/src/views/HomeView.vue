<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { api, unitLabel, type ImportResult, type Media } from "../api/client";
import ImportForm from "../components/ImportForm.vue";
import { dueCounts } from "../settings";

const router = useRouter();
const media = ref<Media[]>([]);
const loading = ref(true);

const titles = computed(() => media.value.map((m) => m.title));

async function load() {
  media.value = await api.listMedia();
  loading.value = false;
}

function onImported(result: ImportResult) {
  router.push({ name: "episode", params: { id: result.mediaUnitId } });
}

onMounted(load);
</script>

<template>
  <div class="home">
    <section>
      <h1>Bibliothek</h1>
      <p v-if="loading" class="muted">Lädt …</p>
      <div v-else-if="media.length === 0" class="card empty">
        <p>Noch nichts importiert.</p>
        <p class="muted">Lade rechts eine Untertiteldatei hoch, um loszulegen.</p>
      </div>
      <div v-for="entry in media" :key="entry.id" class="card media-card">
        <h2>{{ entry.title }}</h2>
        <ul class="unit-list">
          <li v-for="unit in entry.units" :key="unit.id">
            <RouterLink :to="{ name: 'episode', params: { id: unit.id } }">
              <span>{{ unitLabel(unit) }}</span>
              <span class="muted">{{ unit.subtitleCount }} Zeilen</span>
            </RouterLink>
          </li>
        </ul>
      </div>
    </section>
    <aside>
      <div v-if="dueCounts" class="card due-card">
        <h2>Heute lernen</h2>
        <div class="review-counts">
          <span class="count-new" title="Neu">{{ dueCounts.new }}</span>
          <span class="count-learning" title="Lernen">{{ dueCounts.learning }}</span>
          <span class="count-review" title="Wiederholen">{{ dueCounts.review }}</span>
        </div>
        <RouterLink
          v-if="dueCounts.new + dueCounts.learning + dueCounts.review"
          :to="{ name: 'review' }"
          class="button primary"
        >
          Lernen starten
        </RouterLink>
        <p v-else class="muted">Gerade nichts fällig.</p>
      </div>
      <ImportForm :known-titles="titles" @imported="onImported" />
    </aside>
  </div>
</template>

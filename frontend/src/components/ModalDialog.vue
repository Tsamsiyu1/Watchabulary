<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { t } from "../i18n";

/** Fenster über der Seite, sichtbar solange es eingebunden ist. Escape und × schließen es, ein Klick daneben nicht, damit keine Eingaben verloren gehen. */
defineProps<{ title: string; small?: boolean }>();
const emit = defineEmits<{ close: [] }>();

const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());
// Erst schließen, dann entfernen: So bekommt der Knopf den Fokus zurück, der es geöffnet hat
onBeforeUnmount(() => dialog.value?.close());
</script>

<template>
  <dialog ref="dialog" class="modal" :class="{ small }" :aria-label="title" @cancel.prevent="emit('close')">
    <header>
      <h2>{{ title }}</h2>
      <button type="button" class="modal-close" :aria-label="t('Close')" @click="emit('close')">×</button>
    </header>
    <div class="modal-body"><slot /></div>
  </dialog>
</template>

import { ref } from "vue";

import { sourceText } from "./i18n";
import type { ReviewExample, SceneRequest } from "./api/client";

/** Szene, die der Player gerade zeigt (null = geschlossen). */
export const currentScene = ref<SceneRequest | null>(null);

export function playScene(scene: SceneRequest) {
  currentScene.value = scene;
}

/** Szene zu einem Beispielsatz, null ohne verknüpftes Video. */
export function sceneOf(example: Omit<ReviewExample, "furigana" | "mediaUnitId"> | undefined): SceneRequest | null {
  if (!example?.jellyfinItemId) return null;
  return {
    itemId: example.jellyfinItemId,
    mediaSourceId: example.jellyfinMediaSourceId,
    title: sourceText(example.source),
    subtitleId: example.subtitleId,
    startTime: example.startTime,
    endTime: example.endTime,
    text: example.text,
  };
}

export function closeScene() {
  currentScene.value = null;
}

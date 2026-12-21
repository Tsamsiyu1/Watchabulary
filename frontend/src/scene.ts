import { ref } from "vue";

import type { SceneRequest } from "./api/client";

/** Szene, die der Player gerade zeigt (null = geschlossen). */
export const currentScene = ref<SceneRequest | null>(null);

export function playScene(scene: SceneRequest) {
  currentScene.value = scene;
}

export function closeScene() {
  currentScene.value = null;
}

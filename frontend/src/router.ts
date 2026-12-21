import { createRouter, createWebHistory } from "vue-router";

import EpisodeView from "./views/EpisodeView.vue";
import HomeView from "./views/HomeView.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "home", component: HomeView },
    { path: "/episode/:id", name: "episode", component: EpisodeView, props: (route) => ({ id: Number(route.params.id) }) },
  ],
});

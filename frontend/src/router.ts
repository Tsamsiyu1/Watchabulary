import { createRouter, createWebHistory } from "vue-router";

import { onUnauthorized } from "./api/client";
import { currentUser, loadSession } from "./auth";
import AccountView from "./views/AccountView.vue";
import EpisodeView from "./views/EpisodeView.vue";
import HomeView from "./views/HomeView.vue";
import LoginView from "./views/LoginView.vue";
import ReviewView from "./views/ReviewView.vue";
import SeriesView from "./views/SeriesView.vue";

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "home", component: HomeView },
    { path: "/serie/:id", name: "series", component: SeriesView, props: (route) => ({ id: Number(route.params.id) }) },
    { path: "/episode/:id", name: "episode", component: EpisodeView, props: (route) => ({ id: Number(route.params.id) }) },
    {
      path: "/lernen",
      name: "review",
      component: ReviewView,
      props: (route) => ({ episode: route.query.episode ? Number(route.query.episode) : null }),
    },
    { path: "/konto", name: "account", component: AccountView },
    { path: "/login", name: "login", component: LoginView, meta: { public: true } },
  ],
});

router.beforeEach(async (to) => {
  const user = await loadSession();
  if (!user && !to.meta.public) return { name: "login", query: { redirect: to.fullPath } };
  if (user && to.name === "login") return { name: "home" };
});

// Sitzung abgelaufen → zur Anmeldung
onUnauthorized(() => {
  currentUser.value = null;
  const current = router.currentRoute.value;
  if (!current.meta.public) router.push({ name: "login", query: { redirect: current.fullPath } });
});

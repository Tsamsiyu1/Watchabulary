import { createRouter, createWebHistory, type RouteLocationNormalized } from "vue-router";

import { onUnauthorized } from "./api/client";
import { authConfig, currentUser, loadSession } from "./auth";
import { browserLanguage, setUiLanguage } from "./i18n";
import { languagesChosen, settingsOf, setupDone } from "./settings";
import AccountView from "./views/AccountView.vue";
import DashboardView from "./views/DashboardView.vue";
import EpisodeView from "./views/EpisodeView.vue";
import ExamView from "./views/ExamView.vue";
import JlptView from "./views/JlptView.vue";
import LanguagesView from "./views/LanguagesView.vue";
import LibraryView from "./views/LibraryView.vue";
import ListsView from "./views/ListsView.vue";
import ListView from "./views/ListView.vue";
import LoginView from "./views/LoginView.vue";
import ReviewView from "./views/ReviewView.vue";
import SeriesView from "./views/SeriesView.vue";
import ServerSettingsView from "./views/ServerSettingsView.vue";
import SetupView from "./views/SetupView.vue";
import StatsView from "./views/StatsView.vue";
import UpNextView from "./views/UpNextView.vue";
import WelcomeView from "./views/WelcomeView.vue";

/** Was gelernt oder geprüft wird, steht in der Adresse */
const studyProps = ({ query }: RouteLocationNormalized) => ({
  episode: query.episode ? Number(query.episode) : null,
  series: query.series ? Number(query.series) : null,
  season: query.season === undefined ? undefined : query.season === "none" ? null : Number(query.season),
  jlpt: query.jlpt === "all" ? ("all" as const) : /^[1-6]$/.test(String(query.jlpt)) ? Number(query.jlpt) : null,
  list: query.list ? Number(query.list) : null,
  prepare: query.prepare === "true",
});

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "home", component: DashboardView },
    { path: "/library", name: "library", component: LibraryView },
    { path: "/next", name: "next", component: UpNextView },
    { path: "/series/:id", name: "series", component: SeriesView, props: (route) => ({ id: Number(route.params.id) }) },
    { path: "/episode/:id", name: "episode", component: EpisodeView, props: (route) => ({ id: Number(route.params.id) }) },
    // Erst laden, wenn jemand etwas schaut
    { path: "/watch/:id(\\d+)", name: "watch", component: () => import("./views/WatchView.vue"), props: (route) => ({ id: Number(route.params.id) }) },
    { path: "/jlpt/:level([1-6])", name: "jlpt", component: JlptView, props: (route) => ({ level: Number(route.params.level) }) },
    { path: "/lists", name: "lists", component: ListsView },
    { path: "/lists/:id(\\d+)", name: "list", component: ListView, props: (route) => ({ id: Number(route.params.id) }) },
    { path: "/review", name: "review", component: ReviewView, props: studyProps },
    { path: "/exam", name: "exam", component: ExamView, props: studyProps },
    { path: "/brush-up", name: "brush-up", component: ExamView, props: (route) => ({ ...studyProps(route), brushUp: true }) },
    { path: "/stats", name: "stats", component: StatsView },
    { path: "/account", name: "account", component: AccountView },
    {
      path: "/settings/:section(statistics|import|libraries|words|languages|dictionary|ratings)",
      name: "settings",
      component: ServerSettingsView,
      props: true,
      meta: { admin: true },
    },
    {
      path: "/settings/users/:tab(accounts|new)?",
      name: "users",
      component: ServerSettingsView,
      props: ({ params }) => ({ section: "users", userTab: params.tab || "accounts" }),
      meta: { admin: true },
    },
    // So hieß der Bereich bis Version 0.26
    { path: "/settings/subtitles", redirect: "/settings/libraries" },
    { path: "/settings/registration", redirect: "/settings/users/new" },
    {
      path: "/settings/connections/:tab(media|subtitles|translation|sign-in)?",
      name: "connections",
      component: ServerSettingsView,
      props: ({ params }) => ({ section: "connections", tab: params.tab || "media" }),
      meta: { admin: true },
    },
    { path: "/settings/:rest(.*)?", redirect: "/settings/import" },
    { path: "/languages", name: "languages", component: LanguagesView },
    { path: "/welcome/:step(trainer|methods|tutorial)?", name: "welcome", component: WelcomeView, props: ({ params }) => ({ step: params.step || "trainer" }) },
    // Noch einmal ansehen, von der Kontoseite aus
    { path: "/tutorial", name: "tutorial", component: WelcomeView, props: { step: "tutorial", again: true } },
    { path: "/setup", name: "setup", component: SetupView, meta: { public: true } },
    { path: "/login", name: "login", component: LoginView, meta: { public: true } },
  ],
});

router.beforeEach(async (to) => {
  const user = await loadSession();
  // Ohne Konto gibt es noch keine Einstellung
  if (!user) await setUiLanguage(browserLanguage());
  // Erster Start: zuerst das Admin-Konto anlegen
  if (!user && authConfig.value.setupRequired) return to.name === "setup" ? undefined : { name: "setup" };
  if (to.name === "setup") return { name: "home" };
  if (!user && !to.meta.public) return { name: "login", query: { redirect: to.fullPath } };
  if (user) {
    // Scheitert das Laden, soll die Seite selbst den Fehler zeigen
    await settingsOf(user.id).catch(() => {});
    const query = ["login", "languages", "welcome"].includes(String(to.name)) ? { redirect: String(to.query.redirect ?? "/") } : { redirect: to.fullPath };
    if (!languagesChosen.value) {
      if (to.name !== "languages") return { name: "languages", query };
    } else if (!setupDone.value) {
      // Zurück zu den Sprachen darf man dabei noch
      if (to.name !== "welcome" && to.name !== "languages") return { name: "welcome", query };
    } else if (to.name === "languages") {
      return { name: "account" };
    } else if (to.name === "welcome") {
      return { name: "home" };
    }
  }
  if (to.meta.admin && !user?.isAdmin) return { name: "home" };
  if (user && to.name === "login") return { name: "home" };
});

// Sitzung abgelaufen → zur Anmeldung
onUnauthorized(() => {
  currentUser.value = null;
  const current = router.currentRoute.value;
  if (!current.meta.public) router.push({ name: "login", query: { redirect: current.fullPath } });
});

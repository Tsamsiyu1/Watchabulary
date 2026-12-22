import { createApp } from "vue";

import App from "./App.vue";
import { registerServiceWorker } from "./install";
import "./layout";
import { router } from "./router";
import "./style.css";
import "./theme";

createApp(App).use(router).mount("#app");

registerServiceWorker();

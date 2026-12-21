import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    // Im Entwicklungsmodus gehen API-Aufrufe an das Backend.
    proxy: { "/api": "http://localhost:3000" },
  },
});

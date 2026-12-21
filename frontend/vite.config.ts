import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue()],
  // hls.js (Video-Player) wird nur bei Bedarf geladen und ist allein ~580 kB groß
  build: { chunkSizeWarningLimit: 700 },
  server: {
    port: 5173,
    // Im Entwicklungsmodus gehen API-Aufrufe an das Backend.
    proxy: { "/api": "http://localhost:3000" },
  },
});

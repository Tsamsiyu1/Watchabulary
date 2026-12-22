import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue()],
  // hls.js (Video-Player) wird nur bei Bedarf geladen und ist allein ~580 kB groß
  build: { chunkSizeWarningLimit: 700 },
  server: {
    port: 5173,
    // Im Entwicklungsmodus gehen API-Aufrufe an das Backend.
    // changeOrigin: false behält den Host des Browsers, sonst lehnt Better Auth
    // Anmeldung und Registrierung als fremde Herkunft ab ("Invalid origin").
    proxy: { "/api": { target: "http://localhost:3000", changeOrigin: false } },
  },
});

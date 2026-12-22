import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Postgres im Testprozess braucht beim ersten Start einige Sekunden (test:postgres)
    hookTimeout: 60_000,
  },
});

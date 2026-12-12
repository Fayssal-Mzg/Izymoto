import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup-env.ts"],
    testTimeout: 20000,
    hookTimeout: 30000,
    // Les suites partagent la même instance d'émulateur : exécution séquentielle.
    fileParallelism: false,
    // Un seul processus enfant, fichiers à la suite : évite le plantage « Channel closed » (worker
    // tué en cours de suite) observé avec un processus par fichier.
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
  },
});

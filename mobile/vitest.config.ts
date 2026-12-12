import { defineConfig } from "vitest/config";

// Tests des fonctions pures de packages/shared (D-009). Config propre à mobile/ : le
// `npm test` de la racine (émulateur Firebase) ne les exécute pas.
export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/shared/tests/**/*.test.ts", "apps/*/tests/**/*.test.ts"],
  },
});

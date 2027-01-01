import { defineConfig } from "vitest/config";
export default defineConfig({
  esbuild: { useDefineForClassFields: false },
  test: { environment: "node", include: ["src/**/*.test.ts"], testTimeout: 30000 },
});

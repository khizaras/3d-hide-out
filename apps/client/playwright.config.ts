import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "../../tests/e2e",
  timeout: 90000,
  workers: 1,
  use: { baseURL: "http://localhost:5173", trace: "on-first-retry" },
  webServer: [
    { command: "pnpm --filter @hideout/server exec tsx src/index.ts", url: "http://localhost:2567/health", reuseExistingServer: true, timeout: 60000 },
    { command: "pnpm --filter @hideout/client dev", url: "http://localhost:5173", reuseExistingServer: true, timeout: 60000 },
  ],
});

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: true },
  build: {
    target: "es2022",
    sourcemap: true,
    // Keep the game bundle out of one 5.8 MB blob: three and React become
    // long-lived vendor chunks; Rapier is lazy-loaded separately via
    // dynamic import() in prediction.ts, so the menu loads without WASM.
    rolldownOptions: {
      output: {
        manualChunks(id: string): string | undefined {
          if (id.includes("node_modules/three")) return "three";
          if (id.includes("node_modules/react") || id.includes("node_modules/scheduler")) return "react";
          return undefined;
        },
      },
    },
  },
});

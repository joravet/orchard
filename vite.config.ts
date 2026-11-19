// Builds the injected UI as one self-contained script: dist/ui/orchard-ui.js
// (CSS is inlined via `?inline` and applied inside a shadow root).
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Source maps triple the bundle (it is read and parsed on every page load), so
// only debug builds (npm run start:debug -> --mode debug) include them.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist/ui",
    emptyOutDir: true,
    sourcemap: mode === "debug" ? "inline" : false,
    target: "chrome120",
    lib: {
      entry: "src/ui/index.tsx",
      name: "Orchard",
      formats: ["iife"],
      fileName: () => "orchard-ui.js",
    },
  },
}));

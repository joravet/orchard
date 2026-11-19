// `npm run dev:ui` - runs the UI in a normal browser against a mock MusicKit,
// with hot reload. Great for UI work without Electron or an Apple account.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "src/dev",
  plugins: [react()],
  server: { port: 5199, open: true },
});

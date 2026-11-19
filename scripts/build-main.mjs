// Bundles the Electron main process and preload script with esbuild.
import { build } from "esbuild";

await build({
  entryPoints: ["src/main/main.ts", "src/main/preload.ts"],
  outdir: "dist/main",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  sourcemap: true,
  logLevel: "info",
});

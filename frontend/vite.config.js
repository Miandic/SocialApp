import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { build } from "esbuild";

// The sandbox has an opaque origin and cannot import modules from Vite.
// Ship its runtime as one classic script, using the same scope code as the editor.
const sandboxRuntime = {
  name: "diffract-sandbox-runtime",
  async load(id) {
    if (!id.endsWith("/plugins/runtime/plugin-api.js?bundle")) return;
    const result = await build({
      entryPoints: [id.slice(0, -"?bundle".length)],
      bundle: true,
      format: "iife",
      target: "es2022",
      minify: true,
      write: false,
      metafile: true,
    });
    for (const file of Object.keys(result.metafile.inputs)) {
      if (file.startsWith("src/")) this.addWatchFile(resolve(file));
    }
    return "export default " + JSON.stringify(result.outputFiles[0].text);
  },
};

export default defineConfig({
  plugins: [react(), sandboxRuntime],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.DIFFRACT_API_ORIGIN || "http://127.0.0.1:3000",
        changeOrigin: true,
        ws: true,
      },
    },
  },
});

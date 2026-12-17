import { defineConfig } from "vite";

export default defineConfig({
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

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // All app traffic to the Bun server; keeps cookies same-origin.
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
        // SSE-compatible: don't buffer the response.
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes) => {
            proxyRes.headers["x-accel-buffering"] = "no";
          });
        },
      },
    },
  },
});

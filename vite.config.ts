import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// Two entry pages: "/" (host) and "/play" (mobile player).
export default defineConfig({
  plugins: [react()],
  base: "/",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        host: resolve(__dirname, "index.html"),
        player: resolve(__dirname, "play/index.html"),
      },
    },
  },
});

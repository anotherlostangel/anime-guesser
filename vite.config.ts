import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

function copyPublicData(): Plugin {
  return {
    name: "copy-public-data",
    apply: "build",
    closeBundle() {
      const src = resolve(__dirname, "public/data");
      if (!existsSync(src)) return;
      const dest = resolve(__dirname, "dist/data");
      mkdirSync(dest, { recursive: true });
      cpSync(src, dest, { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), copyPublicData()],
  build: {
    // Skip copying huge static folders like /public/frames on every build.
    copyPublicDir: false,
  },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
      "/socket.io": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
        ws: true,
      },
    },
    watch: {
      ignored: ["**/public/frames/**", "**/public/videos/**"],
    },
  },
});


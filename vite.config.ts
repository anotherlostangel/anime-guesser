import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

function copyPublicData(): Plugin {
  const copyDirIfExists = (relativeSrc: string, relativeDest: string): void => {
    const src = resolve(__dirname, relativeSrc);
    if (!existsSync(src)) return;
    const dest = resolve(__dirname, relativeDest);
    mkdirSync(dest, { recursive: true });
    cpSync(src, dest, { recursive: true });
  };

  return {
    name: "copy-public-data",
    apply: "build",
    closeBundle() {
      copyDirIfExists("public/data", "dist/data");
      copyDirIfExists("public/avatars", "dist/avatars");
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

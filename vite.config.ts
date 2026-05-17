import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { compression } from "vite-plugin-compression2";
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
      copyDirIfExists("public/openings/data", "dist/openings/data");
    },
  };
}

const COMPRESS_EXTENSIONS = /\.(js|mjs|css|html|json|svg|wasm)$/i;

export default defineConfig({
  plugins: [
    react(),
    copyPublicData(),
    compression({
      algorithms: ["gzip"],
      include: COMPRESS_EXTENSIONS,
      threshold: 1024,
      deleteOriginalAssets: false,
    }),
    compression({
      algorithms: ["brotliCompress"],
      include: COMPRESS_EXTENSIONS,
      threshold: 1024,
      deleteOriginalAssets: false,
    }),
  ],
  build: {
    // Skip copying huge static folders like /public/frames on every build.
    copyPublicDir: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (
            id.includes("react-dom") ||
            id.includes("/react/") ||
            id.includes("scheduler")
          ) {
            return "vendor-react";
          }
          if (id.includes("socket.io-client") || id.includes("engine.io")) {
            return "vendor-socket";
          }
          if (id.includes("@dnd-kit") || id.includes("html-to-image")) {
            return "vendor-tierlist";
          }
          return "vendor";
        },
      },
    },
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

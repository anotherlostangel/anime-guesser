import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { compression } from "vite-plugin-compression2";
import { VitePWA } from "vite-plugin-pwa";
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
  const copyFileIfExists = (relativeSrc: string, relativeDest: string): void => {
    const src = resolve(__dirname, relativeSrc);
    if (!existsSync(src)) return;
    cpSync(src, resolve(__dirname, relativeDest));
  };

  return {
    name: "copy-public-data",
    apply: "build",
    closeBundle() {
      copyDirIfExists("public/data", "dist/data");
      copyDirIfExists("public/avatars", "dist/avatars");
      copyDirIfExists("public/openings/data", "dist/openings/data");
      copyFileIfExists("public/favicon.svg", "dist/favicon.svg");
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
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.svg", "data/anime.json", "openings/data/anime.json"],
      manifest: {
        name: "Anime Quiz Arena",
        short_name: "AnimeQuiz",
        description: "Угадывай аниме по кадрам и опенингам.",
        theme_color: "#0d0d0d",
        background_color: "#0d0d0d",
        display: "standalone",
        start_url: "/",
        scope: "/",
        icons: [
          {
            src: "/favicon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        // Не precache-им гигантские .br/.gz сейблинги и сам датасет вопросов.
        globPatterns: ["**/*.{js,css,html,ico,svg,woff2}"],
        globIgnores: ["**/*.gz", "**/*.br", "data/questions.json"],
        // Сам index.html нужно всегда брать свежий (deploy меняет ссылки на чанки).
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/socket\.io\//, /^\/_internal\//],
        runtimeCaching: [
          {
            // Кадры — иммутабельные, можно держать в IndexedDB-кэше навсегда.
            urlPattern: /\/api\/frame\/.+$/,
            handler: "CacheFirst",
            options: {
              cacheName: "afg-frames",
              expiration: { maxEntries: 1000, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Метаданные тайтлов и dataset — обновляем фоном, но
            // показываем последние известные.
            urlPattern: /\/(api\/dataset|data\/anime\.json|openings\/data\/anime\.json)$/,
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "afg-meta",
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Опенинги (Range-видео) — пропускаем мимо SW: NetworkOnly,
            // чтобы браузер сам делал Range-запросы напрямую к серверу.
            urlPattern: /\/api\/opening-media\/.+$/,
            handler: "NetworkOnly",
          },
        ],
      },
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

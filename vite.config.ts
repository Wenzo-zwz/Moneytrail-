import { execFileSync } from "node:child_process";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { getCloudConfigError } from "./src/lib/cloudConfig.ts";

// Project sites on GitHub Pages live below /<repository>/; normal hosting uses /.
const base = process.env.MONEYTRAIL_BASE_PATH || "/";
if (!/^\/(?:[A-Za-z0-9._-]+\/)*$/.test(base)) {
  throw new Error("MONEYTRAIL_BASE_PATH must be a path starting and ending with /.");
}

// Keep the revision in the installed bundle so it still identifies an offline copy.
function buildRevision() {
  const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
  const deployed = process.env.GITHUB_SHA;
  if (deployed && sha.test(deployed)) return deployed.slice(0, 7).toLowerCase();
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (sha.test(head)) return head.slice(0, 7);
  } catch { /* Source archives and local builds may not have Git. */ }
  return "本地构建";
}

export default defineConfig(({ mode, command }) => {
  const environment = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  if (environment.MONEYTRAIL_REQUIRE_CLOUD === "1") {
    const error = getCloudConfigError(environment);
    if (error) throw new Error(`Account deployment blocked: ${error}`);
  }
  return {
  base,
  define: { __MONEYTRAIL_VERSION__: JSON.stringify(command === "build" ? buildRevision() : "开发版") },
  // Keep unchanged framework and SDK assets reusable across app updates.
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: "supabase", test: /node_modules[\\/]@supabase[\\/]/ },
          ],
        },
      },
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: "prompt",
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Moneytrail · 慢慢记账",
        short_name: "慢慢记账",
        description: "理清每月消费，把钱花得明明白白。",
        lang: "zh-CN",
        start_url: base,
        scope: base,
        display: "standalone",
        background_color: "#0b0b0e",
        theme_color: "#0b0b0e",
        icons: [
          {
            src: `${base}icon.svg`,
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
          {
            src: `${base}pwa-192.png`,
            sizes: "192x192",
            type: "image/png",
            purpose: "any maskable",
          },
          {
            src: `${base}pwa-512.png`,
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,webmanifest}"],
        navigateFallback: `${base}index.html`,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: { host: "0.0.0.0", port: 5173, strictPort: true },
  preview: { host: "0.0.0.0", port: 4173, strictPort: true },
  };
});

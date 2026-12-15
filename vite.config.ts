import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { parseProductCliArgs, resolveProductConfig } from "./scripts/product-config.mjs";

const { product } = resolveProductConfig({ ...parseProductCliArgs() });

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] || c));
}

const webPort = Number(process.env.WEB_DEV_PORT) || 18180;
const apiPort = Number(process.env.API_PORT) || 18181;
const apiTarget = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  define: {
    __ROAMER_PRODUCT__: JSON.stringify(product),
  },
  plugins: [
    vue(),
    {
      name: "roamer-product-html",
      transformIndexHtml(html) {
        return html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(product.productName)}</title>`);
      },
    },
  ],
  optimizeDeps: {
    include: [
      "vue",
      "vue-router",
      "marked",
      "highlight.js/lib/core",
      "katex",
      "dompurify",
    ],
  },
  server: {
    host: "127.0.0.1",
    port: webPort,
    strictPort: true,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: false,
      },
      "/mcp": {
        target: apiTarget,
        changeOrigin: false,
      },
      "/healthz": {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: process.env.ROAMER_CLIENT_OUT_DIR || "build/default/dist/client",
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/katex")) return "vendor-katex";
          if (
            id.includes("node_modules/highlight.js") ||
            id.includes("node_modules/marked") ||
            id.includes("node_modules/dompurify")
          ) {
            return "vendor-markdown";
          }
          if (id.includes("node_modules/@material/material-color-utilities")) {
            return "vendor-theme";
          }
          if (id.includes("node_modules")) return "vendor";
        },
      },
    },
  },
});

import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import {
  parseProductCliArgs,
  resolveProductConfig,
  resolveProductLogoAsset,
} from "./scripts/product-config.mjs";
import {
  extractDefinedCssClasses,
  validateUiComponentCssClasses,
  validateUiDirectoryRegistry,
  validateVueTemplateGovernance,
} from "./shared/theme-component-rules";
import { validateCssVarReferences } from "./shared/theme-contract";

const rawProduct = process.env.ROAMER_PRODUCT_JSON
  ? JSON.parse(process.env.ROAMER_PRODUCT_JSON)
  : resolveProductConfig({ ...parseProductCliArgs() }).product;
const resolvedLogo = resolveProductLogoAsset(process.cwd(), rawProduct);
const product = {
  ...rawProduct,
  logoUrl: resolvedLogo.dataUrl,
};

function listFilesRecursive(dir: string, ext: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, ext));
    } else if (entry.name.endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

function createThemeComponentGovernancePlugin(): Plugin {
  const rootDir = process.cwd();
  const srcDir = path.join(rootDir, "src");
  const stylesDir = path.join(srcDir, "styles");
  const uiDir = path.join(srcDir, "components", "ui");

  const loadDefinedClasses = () => {
    const cssFiles = listFilesRecursive(stylesDir, ".css");
    return extractDefinedCssClasses(cssFiles.map((file) => fs.readFileSync(file, "utf-8")));
  };

  const assertUiDir = () => {
    const uiFiles = fs.existsSync(uiDir)
      ? fs.readdirSync(uiDir).filter((name) => name.endsWith(".vue"))
      : [];
    validateUiDirectoryRegistry(uiFiles);
  };

  const norm = (p: string) => {
    const posix = p.replace(/\\/g, "/");
    return process.platform === "win32" ? posix.toLowerCase() : posix;
  };
  const normalizedSrcPrefix = `${norm(srcDir)}/`;

  return {
    name: "roamer-theme-component-governance",
    enforce: "pre",
    buildStart() {
      assertUiDir();
      const cssFiles = listFilesRecursive(stylesDir, ".css");
      for (const file of cssFiles) {
        const rel = path.relative(rootDir, file).replace(/\\/g, "/");
        validateCssVarReferences(rel, fs.readFileSync(file, "utf-8"));
      }
      const definedClasses = loadDefinedClasses();
      for (const file of listFilesRecursive(srcDir, ".vue")) {
        const rel = path.relative(rootDir, file).replace(/\\/g, "/");
        const src = fs.readFileSync(file, "utf-8");
        validateCssVarReferences(rel, src);
        if (rel.startsWith("src/components/ui/")) {
          validateUiComponentCssClasses(rel, src, definedClasses);
          continue;
        }
        validateVueTemplateGovernance(rel, src, definedClasses);
      }
    },
    transform(code, id) {
      if (id.includes("?")) return null;
      const cleanPath = path.resolve(id);
      if (!norm(cleanPath).startsWith(normalizedSrcPrefix)) return null;
      const isCss = cleanPath.endsWith(".css");
      const isVue = cleanPath.endsWith(".vue");
      if (!isCss && !isVue) return null;
      const rel = norm(cleanPath).slice(norm(rootDir).length + 1);
      const displayRel = path.relative(rootDir, cleanPath).replace(/\\/g, "/");
      validateCssVarReferences(displayRel, code);
      if (isCss) return null;
      const definedClasses = loadDefinedClasses();
      if (rel.startsWith("src/components/ui/")) {
        assertUiDir();
        validateUiComponentCssClasses(displayRel, code, definedClasses);
        return null;
      }
      validateVueTemplateGovernance(displayRel, code, definedClasses);
      return null;
    },
  };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] || c));
}

const webPort = Number(process.env.WEB_DEV_PORT) || 18180;
const apiPort = Number(process.env.API_PORT) || 18181;
const apiTarget = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  define: {
    __ROAMER_PRODUCT__: JSON.stringify(product),
    __ROAMER_HAS_UPDATER__: JSON.stringify(Boolean(product.update)),
  },
  plugins: [
    createThemeComponentGovernancePlugin(),
    vue(),
    {
      name: "roamer-product-html",
      transformIndexHtml(html) {
        return html
          .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(product.productName)}</title>`)
          .replace(
            /<link\s+rel="icon"[^>]*>/i,
            `<link rel="icon" type="${resolvedLogo.mimeType}" href="${resolvedLogo.dataUrl}" />`,
          );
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

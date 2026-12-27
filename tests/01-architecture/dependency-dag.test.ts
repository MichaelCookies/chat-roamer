import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const SCANNED_ROOT_DIRS = [
  "shared",
  "core",
  "plugins",
  "server",
  "cli",
  "desktop",
  "src",
] as const;

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".mjs", ".cjs", ".vue"]);
const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mjs", ".cjs", ".vue", ".d.ts", ".d.mts", ".json"];
export const MAX_CODE_FILE_LINES = 960;

export type LayerId =
  | "L0:shared"
  | "L1:core"
  | "L2:plugin-lib"
  | `L2:plugin:${string}`
  | "L3a:server-foundation"
  | "L3b:server-providers"
  | "L3c:server-services"
  | "L4:http-routes"
  | "L4:mcp-adapter"
  | "L4:cli"
  | "L4:desktop"
  | "L4:server-root"
  | "F0:web-leaf"
  | "F1:web-lib"
  | "F2:web-theme"
  | "F3:web-stores"
  | "F4:web-composables"
  | "F5a:web-primitives"
  | "F5:web-ui"
  | "F6:web-components"
  | "F7:web-pages"
  | "F8:web-shell"
  | "F9:web-entry"
  | "UNKNOWN";

const SERVER_FOUNDATION_FILES = new Set([
  "server/env.ts",
  "server/http-utils.ts",
  "server/live.ts",
  "server/meta-store.ts",
  "server/runtime-discovery.ts",
  "server/security.ts",
  "server/source-config.ts",
]);

const FORBIDDEN_LEGACY_FILES = [
  "core/headless-app.ts",
  "server/atomic-json-store.ts",
  "server/lru-cache.ts",
  "server/mailbox.ts",
  "src/components/AppDialog.vue",
  "src/components/AppSelectMenu.vue",
  "src/components/AppSpinner.vue",
  "src/components/AppIcon.vue",
  "src/components/PluginIcon.vue",
] as const;

export interface VirtualModuleFile {
  relPath: string;
  content: string;
}

export interface DagAnalysisReport {
  unclassifiedFiles: string[];
  forbiddenLegacyFiles: string[];
  sharedRuntimeViolations: string[];
  layerEdgeViolations: string[];
  cycles: string[][];
  oversizedFiles: string[];
}

export function classifyModuleLayer(relPosixPath: string): LayerId {
  if (relPosixPath.startsWith("shared/")) return "L0:shared";
  if (relPosixPath.startsWith("core/")) return "L1:core";
  if (relPosixPath.startsWith("plugins/lib/")) return "L2:plugin-lib";
  if (relPosixPath.startsWith("plugins/")) {
    const parts = relPosixPath.split("/");
    if (parts.length >= 3 && parts[1] && parts[1] !== "lib") {
      return `L2:plugin:${parts[1]}`;
    }
    return "UNKNOWN";
  }
  if (relPosixPath === "server/index.ts") return "L4:server-root";
  if (
    relPosixPath === "server/mcp.ts" ||
    relPosixPath === "server/hook-bridge.ts" ||
    relPosixPath.startsWith("server/mcp/")
  ) {
    return "L4:mcp-adapter";
  }
  if (relPosixPath.startsWith("server/routes/")) return "L4:http-routes";
  if (relPosixPath.startsWith("server/providers/")) return "L3b:server-providers";
  if (relPosixPath.startsWith("server/services/")) return "L3c:server-services";
  if (SERVER_FOUNDATION_FILES.has(relPosixPath)) return "L3a:server-foundation";

  if (relPosixPath.startsWith("cli/")) return "L4:cli";
  if (relPosixPath.startsWith("desktop/")) return "L4:desktop";

  if (relPosixPath === "src/main.ts") return "F9:web-entry";
  if (relPosixPath === "src/App.vue" || relPosixPath === "src/router.ts") return "F8:web-shell";
  if (relPosixPath.startsWith("src/pages/")) return "F7:web-pages";
  if (relPosixPath === "src/components/OverlayScrollThumb.vue") return "F5a:web-primitives";
  if (relPosixPath.startsWith("src/components/ui/")) return "F5:web-ui";
  if (relPosixPath.startsWith("src/components/")) return "F6:web-components";
  if (relPosixPath.startsWith("src/composables/")) return "F4:web-composables";
  if (relPosixPath.startsWith("src/stores/")) return "F3:web-stores";
  if (relPosixPath.startsWith("src/theme/")) return "F2:web-theme";
  if (relPosixPath.startsWith("src/lib/")) return "F1:web-lib";
  if (relPosixPath.startsWith("src/icons/") || relPosixPath.startsWith("src/types/")) {
    return "F0:web-leaf";
  }
  return "UNKNOWN";
}

export function isAllowedDependencyEdge(
  fromLayer: LayerId,
  toLayer: LayerId,
  fromPath: string,
  toPath: string,
): boolean {
  if (fromLayer === "UNKNOWN" || toLayer === "UNKNOWN") return false;
  // 任何业务/框架模块均严禁反向导入服务端或前端的唯一启动挂载根
  if (toLayer === "L4:server-root" || toLayer === "F9:web-entry") return false;

  // 非 Vue 表现层严禁导入 .vue 组件文件
  const nonVueWebLayers = new Set<LayerId>([
    "F0:web-leaf",
    "F1:web-lib",
    "F2:web-theme",
    "F3:web-stores",
    "F4:web-composables",
  ]);
  if (nonVueWebLayers.has(fromLayer) && toPath.endsWith(".vue")) return false;

  // F7 页面层之间禁止页面互引 .vue
  if (fromLayer === "F7:web-pages" && toLayer === "F7:web-pages" && fromPath !== toPath && toPath.endsWith(".vue")) {
    return false;
  }

  switch (fromLayer) {
    case "L0:shared":
      return toLayer === "L0:shared";
    case "L1:core":
      return toLayer === "L0:shared" || toLayer === "L1:core";
    case "L2:plugin-lib":
      return toLayer === "L0:shared" || toLayer === "L2:plugin-lib";
    case "L3a:server-foundation":
      return toLayer === "L0:shared" || toLayer === "L1:core" || toLayer === "L3a:server-foundation";
    case "L3b:server-providers":
      return (
        toLayer === "L0:shared" ||
        toLayer === "L1:core" ||
        toLayer === "L3a:server-foundation" ||
        toLayer === "L3b:server-providers"
      );
    case "L3c:server-services":
      return (
        toLayer === "L0:shared" ||
        toLayer === "L1:core" ||
        toLayer === "L3a:server-foundation" ||
        toLayer === "L3b:server-providers" ||
        toLayer === "L3c:server-services"
      );
    case "L4:http-routes":
      return (
        toLayer === "L0:shared" ||
        toLayer === "L1:core" ||
        toLayer === "L3a:server-foundation" ||
        toLayer === "L3b:server-providers" ||
        toLayer === "L3c:server-services" ||
        toLayer === "L4:http-routes"
      );
    case "L4:mcp-adapter":
      return (
        toLayer === "L0:shared" ||
        toLayer === "L1:core" ||
        toLayer === "L3a:server-foundation" ||
        toLayer === "L3b:server-providers" ||
        toLayer === "L3c:server-services" ||
        toLayer === "L4:mcp-adapter"
      );
    case "L4:cli":
      return (
        toLayer === "L0:shared" ||
        toLayer === "L1:core" ||
        toLayer === "L3a:server-foundation" ||
        toLayer === "L3b:server-providers" ||
        toLayer === "L3c:server-services" ||
        toLayer === "L4:cli"
      );
    case "L4:desktop":
      return toLayer === "L0:shared" || toLayer === "L4:desktop";
    case "L4:server-root":
      return (
        toLayer === "L0:shared" ||
        toLayer === "L1:core" ||
        toLayer === "L3a:server-foundation" ||
        toLayer === "L3b:server-providers" ||
        toLayer === "L3c:server-services" ||
        toLayer === "L4:http-routes" ||
        toLayer === "L4:mcp-adapter"
      );
    case "F0:web-leaf":
      return toLayer === "L0:shared" || toLayer === "F0:web-leaf";
    case "F1:web-lib":
      return toLayer === "L0:shared" || toLayer === "F0:web-leaf" || toLayer === "F1:web-lib";
    case "F2:web-theme":
      return (
        toLayer === "L0:shared" ||
        toLayer === "F0:web-leaf" ||
        toLayer === "F1:web-lib" ||
        toLayer === "F2:web-theme"
      );
    case "F3:web-stores":
      return (
        toLayer === "L0:shared" ||
        toLayer === "F0:web-leaf" ||
        toLayer === "F1:web-lib" ||
        toLayer === "F3:web-stores"
      );
    case "F4:web-composables":
      return (
        toLayer === "L0:shared" ||
        toLayer === "F0:web-leaf" ||
        toLayer === "F1:web-lib" ||
        toLayer === "F2:web-theme" ||
        toLayer === "F3:web-stores" ||
        toLayer === "F4:web-composables"
      );
    case "F5a:web-primitives":
      return (
        toLayer === "L0:shared" ||
        toLayer === "F0:web-leaf" ||
        toLayer === "F1:web-lib" ||
        toLayer === "F5a:web-primitives"
      );
    case "F5:web-ui":
      return (
        toLayer === "L0:shared" ||
        toLayer === "F0:web-leaf" ||
        toLayer === "F1:web-lib" ||
        toLayer === "F2:web-theme" ||
        toLayer === "F5a:web-primitives" ||
        toLayer === "F5:web-ui"
      );
    case "F6:web-components":
      return (
        toLayer === "L0:shared" ||
        toLayer === "F0:web-leaf" ||
        toLayer === "F1:web-lib" ||
        toLayer === "F2:web-theme" ||
        toLayer === "F3:web-stores" ||
        toLayer === "F4:web-composables" ||
        toLayer === "F5a:web-primitives" ||
        toLayer === "F5:web-ui" ||
        toLayer === "F6:web-components"
      );
    case "F7:web-pages":
      return (
        toLayer === "L0:shared" ||
        toLayer === "F0:web-leaf" ||
        toLayer === "F1:web-lib" ||
        toLayer === "F2:web-theme" ||
        toLayer === "F3:web-stores" ||
        toLayer === "F4:web-composables" ||
        toLayer === "F5a:web-primitives" ||
        toLayer === "F5:web-ui" ||
        toLayer === "F6:web-components" ||
        toLayer === "F7:web-pages"
      );
    case "F8:web-shell":
      return (
        toLayer === "L0:shared" ||
        toLayer === "F0:web-leaf" ||
        toLayer === "F1:web-lib" ||
        toLayer === "F2:web-theme" ||
        toLayer === "F3:web-stores" ||
        toLayer === "F4:web-composables" ||
        toLayer === "F5a:web-primitives" ||
        toLayer === "F5:web-ui" ||
        toLayer === "F6:web-components" ||
        toLayer === "F7:web-pages" ||
        toLayer === "F8:web-shell"
      );
    case "F9:web-entry":
      return (
        toLayer === "L0:shared" ||
        toLayer.startsWith("F")
      );
    default: {
      if (fromLayer.startsWith("L2:plugin:")) {
        return toLayer === "L0:shared" || toLayer === "L2:plugin-lib" || toLayer === fromLayer;
      }
      return false;
    }
  }
}

function stripCommentsForImports(source: string, isVue: boolean): string {
  let body = source;
  if (isVue) {
    const scripts: string[] = [];
    const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
    let match: RegExpExecArray | null;
    while ((match = scriptRe.exec(source)) !== null) {
      scripts.push(match[1]);
    }
    body = scripts.join("\n");
  }
  return body
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

function extractImportSpecifiers(source: string, relPath: string): string[] {
  const cleaned = stripCommentsForImports(source, relPath.endsWith(".vue"));
  const specs: string[] = [];
  const staticRe = /(?:^|[\n;])\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicRe = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = staticRe.exec(cleaned)) !== null) {
    specs.push(m[1]);
  }
  while ((m = dynamicRe.exec(cleaned)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

function resolveRelativeSpecifier(
  fromRelPath: string,
  specifier: string,
  knownFiles: Set<string>,
): string | null {
  if (!specifier.startsWith(".")) return null;
  const fromDir = path.posix.dirname(fromRelPath);
  const rawTarget = path.posix.normalize(path.posix.join(fromDir, specifier));
  if (knownFiles.has(rawTarget)) return rawTarget;
  for (const ext of RESOLVE_EXTENSIONS) {
    if (knownFiles.has(`${rawTarget}${ext}`)) return `${rawTarget}${ext}`;
  }
  for (const ext of RESOLVE_EXTENSIONS) {
    const idx = path.posix.join(rawTarget, `index${ext}`);
    if (knownFiles.has(idx)) return idx;
  }
  return null;
}

function findStronglyConnectedCycles(graph: Map<string, Set<string>>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(graph.get(v) ?? [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        cycles.push(scc.reverse());
      } else if (scc.length === 1 && graph.get(v)?.has(v)) {
        cycles.push([v, v]);
      }
    }
  };

  for (const node of [...graph.keys()].sort()) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }
  return cycles;
}

export function analyzeModuleGraph(
  files: VirtualModuleFile[],
  options: { maxLines?: number } = {},
): DagAnalysisReport {
  const maxLines = options.maxLines ?? MAX_CODE_FILE_LINES;
  const knownFiles = new Set(files.map((f) => f.relPath));
  const codeFiles = files.filter((f) => CODE_EXTENSIONS.has(path.posix.extname(f.relPath)));
  const codeFileSet = new Set(codeFiles.map((f) => f.relPath));

  const unclassifiedFiles: string[] = [];
  const forbiddenLegacyFiles: string[] = [];
  const sharedRuntimeViolations: string[] = [];
  const layerEdgeViolations: string[] = [];
  const oversizedFiles: string[] = [];
  const graph = new Map<string, Set<string>>();

  for (const legacy of FORBIDDEN_LEGACY_FILES) {
    if (knownFiles.has(legacy)) {
      forbiddenLegacyFiles.push(legacy);
    }
  }

  const nodeBuiltinModules = new Set([
    "fs",
    "fs/promises",
    "path",
    "os",
    "child_process",
    "http",
    "https",
    "net",
    "tls",
    "crypto",
    "worker_threads",
    "sqlite",
    "readline",
    "stream",
  ]);

  for (const file of codeFiles) {
    const layer = classifyModuleLayer(file.relPath);
    if (layer === "UNKNOWN") {
      unclassifiedFiles.push(file.relPath);
    }
    const lineCount = file.content.split(/\r?\n/).length;
    if (lineCount > maxLines) {
      oversizedFiles.push(`${file.relPath} (${lineCount} lines > ${maxLines})`);
    }
    const edges = new Set<string>();
    graph.set(file.relPath, edges);

    const specs = extractImportSpecifiers(file.content, file.relPath);
    for (const spec of specs) {
      if (layer === "L0:shared") {
        if (
          spec.startsWith("node:") ||
          nodeBuiltinModules.has(spec) ||
          spec === "electron"
        ) {
          sharedRuntimeViolations.push(`${file.relPath} -> ${spec}`);
        }
      }

      const target = resolveRelativeSpecifier(file.relPath, spec, knownFiles);
      if (!target) continue;
      if (target.startsWith("src/styles/")) continue;

      if (codeFileSet.has(target)) {
        edges.add(target);
      }

      const targetLayer = target.endsWith(".json")
        ? classifyModuleLayer(target)
        : classifyModuleLayer(target);
      if (!isAllowedDependencyEdge(layer, targetLayer, file.relPath, target)) {
        layerEdgeViolations.push(
          `${file.relPath} [${layer}] -> ${target} [${targetLayer}]`,
        );
      }
    }
  }

  const cycles = findStronglyConnectedCycles(graph);
  return {
    unclassifiedFiles,
    forbiddenLegacyFiles,
    sharedRuntimeViolations,
    layerEdgeViolations,
    cycles,
    oversizedFiles,
  };
}

function collectWorkspaceFiles(): VirtualModuleFile[] {
  const results: VirtualModuleFile[] = [];
  const walk = (absDir: string, relPrefix: string) => {
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "build") {
        continue;
      }
      const nextAbs = path.join(absDir, entry.name);
      const nextRel = path.posix.join(relPrefix, entry.name);
      if (entry.isDirectory()) {
        walk(nextAbs, nextRel);
      } else if (entry.isFile()) {
        const ext = path.posix.extname(entry.name);
        if (CODE_EXTENSIONS.has(ext) || ext === ".json" || entry.name.endsWith(".d.mts")) {
          results.push({
            relPath: nextRel,
            content: fs.readFileSync(nextAbs, "utf8"),
          });
        }
      }
    }
  };
  for (const dir of SCANNED_ROOT_DIRS) {
    walk(path.join(ROOT, dir), dir);
  }
  return results;
}

test("架构门禁自检（负向破坏用例）：9 类违规依赖、循环、空壳残留与超限文件必须 100% 触发拦截", () => {
  const negativeReport = analyzeModuleGraph(
    [
      { relPath: "shared/bad-io.ts", content: `import fs from "node:fs";\nimport { x } from "../core/engine";` },
      { relPath: "core/engine.ts", content: `import { reg } from "../server/providers/registry";\nexport const x = 1;` },
      { relPath: "core/cycle-a.ts", content: `import { b } from "./cycle-b";\nexport const a = b;` },
      { relPath: "core/cycle-b.ts", content: `import { a } from "./cycle-a";\nexport const b = a;` },
      { relPath: "plugins/alpha/index.ts", content: `import { m } from "../beta/models";\nexport const p = m;` },
      { relPath: "plugins/beta/models.ts", content: `export const m = 1;` },
      { relPath: "server/providers/registry.ts", content: `export const reg = 1;` },
      { relPath: "server/services/collab.ts", content: `import { gw } from "../mcp/gateway";\nexport const c = gw;` },
      { relPath: "server/mcp/gateway.ts", content: `export const gw = 1;` },
      { relPath: "server/routes/collab-routes.ts", content: `import { gw } from "../mcp/gateway";\nimport { root } from "../index";\nexport const r = [gw, root];` },
      { relPath: "server/index.ts", content: `export const root = 1;` },
      { relPath: "server/mailbox.ts", content: `export * from "../core/engine";` },
      { relPath: "server/stray-unclassified.ts", content: `export const stray = 1;` },
      { relPath: "src/stores/sources.ts", content: `import Icon from "../components/Feature.vue";\nexport const s = Icon;` },
      { relPath: "src/components/ui/UiDialog.vue", content: `<script setup lang="ts">\nimport Feature from "../Feature.vue";\n</script>` },
      { relPath: "src/components/Feature.vue", content: `<script setup lang="ts">\nimport type { Draft } from "../App.vue";\n</script>` },
      { relPath: "src/App.vue", content: `<script setup lang="ts">\nexport interface Draft { a: string }\n</script>` },
      { relPath: "plugins/alpha/huge.ts", content: Array.from({ length: 965 }, (_, i) => `export const v${i} = ${i};`).join("\n") },
    ],
    { maxLines: MAX_CODE_FILE_LINES },
  );

  assert.ok(
    negativeReport.sharedRuntimeViolations.some((v) => v.includes("shared/bad-io.ts -> node:fs")),
    "必须拦截 shared 层导入 node:* 运行时 I/O",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("shared/bad-io.ts") && v.includes("core/engine.ts")),
    "必须拦截 L0 shared -> L1 core 逆向导入",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("core/engine.ts") && v.includes("server/providers/registry.ts")),
    "必须拦截 L1 core -> L3 server 逆向导入",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("plugins/alpha/index.ts") && v.includes("plugins/beta/models.ts")),
    "必须拦截跨兄弟插件包横向导入",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("server/services/collab.ts") && v.includes("server/mcp/gateway.ts")),
    "必须拦截 L3 领域服务层反向导入 L4 MCP 协议层",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("server/routes/collab-routes.ts") && v.includes("server/mcp/gateway.ts")),
    "必须拦截 L4 HTTP 路由横向穿过 L4 MCP 网关",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("server/routes/collab-routes.ts") && v.includes("server/index.ts")),
    "必须拦截业务模块反向导入 server/index.ts 启动根",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("src/stores/sources.ts") && v.includes("src/components/Feature.vue")),
    "必须拦截前端 Store 反向导入 Vue 组件",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("src/components/ui/UiDialog.vue") && v.includes("src/components/Feature.vue")),
    "必须拦截原子 UI 组件层反向导入外层业务组件",
  );
  assert.ok(
    negativeReport.layerEdgeViolations.some((v) => v.includes("src/components/Feature.vue") && v.includes("src/App.vue")),
    "必须拦截子业务组件反向导入根组件 App.vue",
  );
  assert.ok(
    negativeReport.cycles.some((c) => c.includes("core/cycle-a.ts") && c.includes("core/cycle-b.ts")),
    "必须通过 Tarjan 算法检出同层双向依赖死环",
  );
  assert.ok(
    negativeReport.forbiddenLegacyFiles.includes("server/mailbox.ts"),
    "必须拦截已列入淘汰清单的空壳转发文件",
  );
  assert.ok(
    negativeReport.unclassifiedFiles.includes("server/stray-unclassified.ts"),
    "必须拦截未归口到合法分层的散落服务端文件",
  );
  assert.ok(
    negativeReport.oversizedFiles.some((v) => v.includes("plugins/alpha/huge.ts")),
    "必须拦截超过 960 行的代码文件",
  );
});

const workspaceReport = analyzeModuleGraph(collectWorkspaceFiles(), {
  maxLines: MAX_CODE_FILE_LINES,
});

test("DAG-1 零残留空壳转发与旧时代薄皮包装组件", () => {
  assert.deepEqual(
    workspaceReport.forbiddenLegacyFiles,
    [],
    `存在应彻底清理的空壳重导出或旧时代薄皮包装组件:\n${workspaceReport.forbiddenLegacyFiles.join("\n")}`,
  );
});

test("DAG-2 全仓代码文件 100% 归入五层目录规范（零散落未分类文件）", () => {
  assert.deepEqual(
    workspaceReport.unclassifiedFiles,
    [],
    `存在未归入五层目录规范的散落代码文件:\n${workspaceReport.unclassifiedFiles.join("\n")}`,
  );
});

test("DAG-3 L0 shared 纯契约层零 Node/Electron 运行时 I/O 依赖", () => {
  assert.deepEqual(
    workspaceReport.sharedRuntimeViolations,
    [],
    `L0 shared 层存在运行时 I/O 依赖:\n${workspaceReport.sharedRuntimeViolations.join("\n")}`,
  );
});

test("DAG-4 五层单向依赖与前端 F0-F9 分层零逆流、零同级协议横穿、零跨兄弟插件互引", () => {
  assert.deepEqual(
    workspaceReport.layerEdgeViolations,
    [],
    `存在跨层逆流或同级协议横穿依赖:\n${workspaceReport.layerEdgeViolations.join("\n")}`,
  );
});

test("DAG-5 全仓 Tarjan 强连通分量零循环依赖 (SCC === 0)", () => {
  assert.deepEqual(
    workspaceReport.cycles,
    [],
    `存在模块循环依赖 (SCC > 1):\n${workspaceReport.cycles.map((c) => c.join(" <-> ")).join("\n")}`,
  );
});

test(`DAG-6 全仓代码文件体量零例外不超过 ${MAX_CODE_FILE_LINES} 行`, () => {
  assert.deepEqual(
    workspaceReport.oversizedFiles,
    [],
    `存在超过 ${MAX_CODE_FILE_LINES} 行的代码文件:\n${workspaceReport.oversizedFiles.join("\n")}`,
  );
});

const ALLOWED_TEST_SUITES = new Set([
  "01-architecture",
  "02-contracts",
  "03-plugins",
  "04-services",
  "05-protocols",
  "06-ui",
]);

function analyzeTestSuiteTopology(testRelPaths: string[]): string[] {
  const violations: string[] = [];
  for (const rel of testRelPaths) {
    const normalized = rel.replace(/\\/g, "/");
    if (!normalized.startsWith("tests/")) continue;
    const sub = normalized.slice("tests/".length);
    const parts = sub.split("/");
    if (parts[0] === "support") {
      if (normalized.endsWith(".test.ts")) {
        violations.push(`${normalized} (support 目录仅允许存放测试基建与夹具，禁止混放 .test.ts)`);
      }
      continue;
    }
    if (parts.length < 2 || !ALLOWED_TEST_SUITES.has(parts[0])) {
      violations.push(`${normalized} (未归入 01-architecture..06-ui 六层测试目录)`);
      continue;
    }
    const baseName = parts[parts.length - 1];
    if (/^(?:v\d+[-_.]|backend-followup)/i.test(baseName)) {
      violations.push(`${normalized} (禁止保留历史版本补丁命名测试文件)`);
    }
  }
  return violations;
}

test("DAG-7 六层测试目录归口门禁（含负向破坏自检：禁止根目录散落测试与 v1-* / backend-followup 补丁测试名）", () => {
  // 负向破坏自检
  const selfCheck = analyzeTestSuiteTopology([
    "tests/loose-root.test.ts",
    "tests/04-services/v1-3-patch.test.ts",
    "tests/05-protocols/backend-followup.test.ts",
    "tests/support/sneaky.test.ts",
    "tests/06-ui/frontend-runtime-contracts.test.ts",
  ]);
  assert.equal(selfCheck.length, 4, "负向用例必须 100% 拦截散落测试与历史补丁命名");

  const realTestPaths: string[] = [];
  const walkTests = (absDir: string) => {
    for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
      const full = path.join(absDir, ent.name);
      if (ent.isDirectory()) walkTests(full);
      else if (ent.isFile()) realTestPaths.push(path.relative(ROOT, full).replace(/\\/g, "/"));
    }
  };
  walkTests(path.join(ROOT, "tests"));

  const realViolations = analyzeTestSuiteTopology(realTestPaths);
  assert.deepEqual(
    realViolations,
    [],
    `测试目录存在未归口或历史补丁残留文件:\n${realViolations.join("\n")}`,
  );
});

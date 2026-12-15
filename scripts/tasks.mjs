import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { build } from "esbuild";
import path from "node:path";
import {
  parseProductCliArgs,
  promptInteractiveProductConfig,
  writeResolvedProductArtifacts,
} from "./product-config.mjs";

const root = process.cwd();
const binExt = process.platform === "win32" ? ".cmd" : "";

function resolveBin(name) {
  return path.join(root, "node_modules", ".bin", `${name}${binExt}`);
}

function runCommand(cmd, args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: root,
      env,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function runSequence(steps, env = process.env) {
  for (const [cmd, args] of steps) {
    const code = await runCommand(cmd, args, env);
    if (code !== 0) process.exit(code);
  }
}

// 两个纯函数库只参与构建。插件运行时既没有模块加载器，也不依赖宿主源码。
async function buildPlugins() {
  await build({
    entryPoints: ["core/plugin-worker.ts"], bundle: true, format: "esm", platform: "node",
    target: "node22", outfile: "dist/server/plugin-worker.mjs",
  });
  for (const dir of fs.readdirSync("plugins", { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const source = path.join("plugins", dir.name);
    if (!fs.existsSync(path.join(source, "manifest.json"))) continue;
    const out = path.join("dist/plugins", dir.name);
    const result = await build({
      entryPoints: [path.join(source, "index.ts")], outfile: path.join(out, "main.js"),
      bundle: true, platform: "neutral", format: "cjs", mainFields: ["module", "main"], target: "es2022", metafile: true,
      inject: ["shared/providers/aistudio-parser.ts", "shared/markdown-export.ts"],
    });
    if (Object.values(result.metafile.outputs).some(file => file.imports.length)) {
      throw new Error(`插件 ${dir.name} 包含外部依赖`);
    }
    for (const file of ["manifest.json", "icon.svg"]) fs.copyFileSync(path.join(source, file), path.join(out, file));
  }
}

const task = process.argv[2] || "";
const cliOpts = parseProductCliArgs(process.argv.slice(3));
const needsProduct = ["build", "build:client", "build:server", "desktop", "desktop:build"].includes(task);
const resolvedProduct = needsProduct
  ? await promptInteractiveProductConfig({
      rootDir: root,
      cliOpts,
      isDesktopBuild: task === "desktop:build",
    })
  : null;
const product = resolvedProduct?.product ?? null;
const buildEnv = product
  ? {
      ...process.env,
      ROAMER_PRODUCT_JSON: JSON.stringify(product),
      ROAMER_RESOLVED_PRODUCT_PATH: path.join(root, "dist", "server", "product.resolved.json"),
    }
  : process.env;
const roamerDefine = product ? { __ROAMER_PRODUCT__: JSON.stringify(product) } : undefined;

if (["build:plugins", "build", "build:server", "test", "desktop"].includes(task)) await buildPlugins();
if (["build", "build:server", "test"].includes(task)) {
  await build({
    entryPoints: ["cli/roamer.ts"], bundle: true, format: "esm", platform: "node", target: "node22",
    external: ["node:sqlite"], banner: { js: "#!/usr/bin/env node" }, outfile: "dist/cli/roamer.mjs",
    ...(roamerDefine ? { define: roamerDefine } : {}),
  });
  if (process.platform !== "win32") fs.chmodSync("dist/cli/roamer.mjs", 0o755);
}
if (task === "build:plugins") {
  console.log("Built dist/plugins");
} else if (task === "check:client") {
  await runSequence([
    [resolveBin("vue-tsc"), ["--noEmit", "-p", "tsconfig.client.json"]],
  ]);
} else if (task === "check:server") {
  await runSequence([
    [resolveBin("tsc"), ["--noEmit", "-p", "core/tsconfig.json"]],
  ]);
} else if (task === "check") {
  await runSequence([
    [resolveBin("vue-tsc"), ["--noEmit", "-p", "tsconfig.client.json"]],
    [resolveBin("tsc"), ["--noEmit", "-p", "core/tsconfig.json"]],
  ]);
} else if (task === "build:client") {
  await runSequence([[resolveBin("vite"), ["build"]]], buildEnv);
  if (product) writeResolvedProductArtifacts(root, product);
} else if (task === "build:server" || task === "build") {
  const entries = ["index", "mcp", "mcp-codex", "hook-bridge"];
  if (task === "build") {
    await runSequence([[resolveBin("vite"), ["build"]]], buildEnv);
  }
  await build({
    entryPoints: entries.map((name) => `server/${name}.ts`),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["node:sqlite"],
    mainFields: ["module", "main"],
    outdir: "dist/server",
    outExtension: { ".js": ".mjs" },
    ...(roamerDefine ? { define: roamerDefine } : {}),
  });
  if (product) writeResolvedProductArtifacts(root, product);
} else if (task === "desktop") {
  const clientHtml = path.join(root, "dist", "client", "index.html");
  const serverEntry = path.join(root, "dist", "server", "index.mjs");
  const hasExplicitProduct = Boolean(
    cliOpts.profile || cliOpts.configPath || cliOpts.dataFolder || cliOpts.shareData || cliOpts.isolateData || cliOpts.select,
  );
  if (
    hasExplicitProduct ||
    !fs.existsSync(clientHtml) ||
    !fs.existsSync(serverEntry) ||
    !fs.existsSync(path.join(root, "dist/server/hook-bridge.mjs"))
  ) {
    await runSequence([[process.execPath, [path.join(root, "scripts", "tasks.mjs"), "build", "--no-prompt"]]], buildEnv);
  }
  if (product) writeResolvedProductArtifacts(root, product);
  await runSequence([[resolveBin("electron"), ["."]]], buildEnv);
} else if (task === "desktop:build") {
  await runSequence([
    [process.execPath, [path.join(root, "scripts", "tasks.mjs"), "build", "--no-prompt"]],
    [process.execPath, [path.join(root, "scripts", "generate-icon.mjs")]],
  ], buildEnv);
  if (product) writeResolvedProductArtifacts(root, product);
  await runSequence([
    [resolveBin("electron-builder"), ["--config", ".local/electron-builder.config.json", "--win", "nsis"]],
  ], buildEnv);
} else if (task === "test") {
  const testDir = path.join(root, "tests");
  const testFiles = fs
    .readdirSync(testDir)
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => path.join("tests", f));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-tests-"));
  try {
    const env = { ...process.env, HOME: home, USERPROFILE: home, ARCHIVE_DATA_DIR: home };
    for (const key of ["CODEX_HOME", "CLAUDE_HOME", "AGY_DIR", "ANTIGRAVITY_DIR", "AISTUDIO_ARCHIVE_DIR", "ARCHIVE_DIR"]) {
      env[key] = path.join(home, key);
    }
    process.exitCode = await runCommand(resolveBin("tsx"), ["--test", ...testFiles], env);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
} else {
  console.error(`Unknown task: ${task}`);
  process.exit(1);
}

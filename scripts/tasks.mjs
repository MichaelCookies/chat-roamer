import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { build } from "esbuild";
import path from "node:path";
import {
  parseProductCliArgs,
  promptInteractiveProductConfig,
  resolveBuildPaths,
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
async function buildPlugins(targetDistDir = "dist") {
  await build({
    entryPoints: ["core/plugin-worker.ts"], bundle: true, format: "esm", platform: "node",
    target: "node22", outfile: path.join(targetDistDir, "server", "plugin-worker.mjs"),
  });
  for (const dir of fs.readdirSync("plugins", { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const source = path.join("plugins", dir.name);
    if (!fs.existsSync(path.join(source, "manifest.json"))) continue;
    const out = path.join(targetDistDir, "plugins", dir.name);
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

async function buildCli(targetDistDir = "dist", roamerDefine) {
  const outfile = path.join(targetDistDir, "cli", "roamer.mjs");
  await build({
    entryPoints: ["cli/roamer.ts"], bundle: true, format: "esm", platform: "node", target: "node22",
    external: ["node:sqlite"], banner: { js: "#!/usr/bin/env node" }, outfile,
    ...(roamerDefine ? { define: roamerDefine } : {}),
  });
  if (process.platform !== "win32") fs.chmodSync(outfile, 0o755);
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
const buildPaths = resolvedProduct?.paths ?? null;
const buildEnv = product && buildPaths
  ? {
      ...process.env,
      ROAMER_PROFILE: resolvedProduct.profileId,
      ROAMER_OUT_DIR: buildPaths.relOutRoot,
      ROAMER_PRODUCT_JSON: JSON.stringify(product),
      ROAMER_DIST_DIR: buildPaths.distDir,
      ROAMER_CLIENT_OUT_DIR: path.join(buildPaths.distDir, "client"),
      ROAMER_RESOLVED_PRODUCT_PATH: buildPaths.resolvedProductPath,
    }
  : process.env;
const roamerDefine = product ? { __ROAMER_PRODUCT__: JSON.stringify(product) } : undefined;

if (task === "build:plugins") {
  await buildPlugins("dist");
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
  if (product && buildPaths) writeResolvedProductArtifacts(root, product, buildPaths);
} else if (task === "build:server" || task === "build") {
  const entries = ["index", "mcp", "mcp-codex", "hook-bridge"];
  await buildPlugins(buildPaths.distDir);
  await buildCli(buildPaths.distDir, roamerDefine);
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
    outdir: path.join(buildPaths.distDir, "server"),
    outExtension: { ".js": ".mjs" },
    ...(roamerDefine ? { define: roamerDefine } : {}),
  });
  if (product && buildPaths) writeResolvedProductArtifacts(root, product, buildPaths);
} else if (task === "desktop") {
  await buildPlugins(buildPaths.distDir);
  const clientHtml = path.join(buildPaths.distDir, "client", "index.html");
  const serverEntry = path.join(buildPaths.distDir, "server", "index.mjs");
  const hasExplicitProduct = Boolean(
    cliOpts.profile || cliOpts.configPath || cliOpts.dataFolder || cliOpts.outDir || cliOpts.shareData || cliOpts.isolateData || cliOpts.select,
  );
  if (
    hasExplicitProduct ||
    !fs.existsSync(clientHtml) ||
    !fs.existsSync(serverEntry) ||
    !fs.existsSync(path.join(buildPaths.distDir, "server", "hook-bridge.mjs"))
  ) {
    await runSequence([
      [process.execPath, [path.join(root, "scripts", "tasks.mjs"), "build", "--no-prompt", "--out-dir", buildPaths.relOutRoot]],
    ], buildEnv);
  }
  if (product && buildPaths) writeResolvedProductArtifacts(root, product, buildPaths);
  await runSequence([[resolveBin("electron"), ["."]]], buildEnv);
} else if (task === "desktop:build") {
  await runSequence([
    [process.execPath, [path.join(root, "scripts", "tasks.mjs"), "build", "--no-prompt", "--out-dir", buildPaths.relOutRoot]],
    [process.execPath, [path.join(root, "scripts", "generate-icon.mjs")]],
  ], buildEnv);
  if (product && buildPaths) writeResolvedProductArtifacts(root, product, buildPaths);
  await runSequence([
    [resolveBin("electron-builder"), ["--config", buildPaths.builderConfigPath, "--win", "nsis"]],
  ], buildEnv);
} else if (task === "test") {
  await buildPlugins("dist");
  await buildCli("dist");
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
} else if (task === "clean") {
  const target = resolveBuildPaths(root, cliOpts.profile || "default", cliOpts.outDir);
  fs.rmSync(target.outRoot, { recursive: true, force: true });
  console.log(`[clean] 已清理构建目录: ${target.relOutRoot}`);
} else if (task === "clean:all") {
  for (const dir of ["build", "dist", "release"]) {
    fs.rmSync(path.join(root, dir), { recursive: true, force: true });
  }
  console.log("[clean:all] 已清空全部构建产物目录: build/, dist/, release/");
} else {
  console.error(`Unknown task: ${task}`);
  process.exit(1);
}

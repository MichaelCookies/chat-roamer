import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { build } from "esbuild";
import path from "node:path";
import { writeComplianceArtifacts } from "./generate-notices.mjs";
import {
  applyBuildCleanup,
  parseProductCliArgs,
  promptInteractiveProductConfig,
  readPackageVersion,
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

async function buildPluginWorker(targetDistDir = "dist") {
  await build({
    entryPoints: ["core/plugin-worker.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outfile: path.join(targetDistDir, "server", "plugin-worker.mjs"),
  });
}

// 插件构建期不再特权 inject 任何内部辅助库；公共模块须由各插件显式 import 后内联进 main.js。
async function buildPlugins(targetDistDir = "dist", options = {}) {
  const dirs = fs.readdirSync("plugins", { withFileTypes: true })
    .filter((dir) => dir.isDirectory() && fs.existsSync(path.join("plugins", dir.name, "manifest.json")));

  // 空数组 [] 显式表示不内置任何插件（裸骨架构建模式）
  const filterSet = Array.isArray(options.bundledPlugins)
    ? new Set(options.bundledPlugins)
    : null;
  if (filterSet && filterSet.size > 0) {
    const available = new Set(dirs.map((d) => d.name));
    for (const id of filterSet) {
      if (!available.has(id)) {
        throw new Error(`Profile bundledPlugins 中声明的内置插件不存在：${id}`);
      }
    }
  }

  // 只重建本次输出目录中的插件。切换到精简或空清单时也不能留下旧包。
  fs.mkdirSync(targetDistDir, { recursive: true });
  const pluginDir = path.join(fs.realpathSync(targetDistDir), "plugins");
  const rel = path.relative(fs.realpathSync(root), pluginDir);
  if (rel.startsWith("..") || path.isAbsolute(rel) || path.basename(path.dirname(pluginDir)) !== "dist") {
    throw new Error("插件产物目录必须位于仓库内的 dist/plugins");
  }
  fs.rmSync(pluginDir, { recursive: true, force: true });
  fs.mkdirSync(pluginDir, { recursive: true });
  await buildPluginWorker(targetDistDir);
  const stampedVersion = options.version || readPackageVersion(root);
  for (const dir of dirs) {
    if (filterSet && !filterSet.has(dir.name)) continue;
    const source = path.join("plugins", dir.name);
    const out = path.join(pluginDir, dir.name);
    fs.mkdirSync(out, { recursive: true });
    const result = await build({
      entryPoints: [path.join(source, "index.ts")],
      outfile: path.join(out, "main.js"),
      bundle: true,
      platform: "neutral",
      format: "cjs",
      mainFields: ["module", "main"],
      target: "es2022",
      metafile: true,
    });
    if (Object.values(result.metafile.outputs).some((file) => file.imports.length)) {
      throw new Error(`插件 ${dir.name} 包含外部依赖`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(source, "manifest.json"), "utf-8"));
    manifest.version = stampedVersion;
    fs.writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
    fs.copyFileSync(path.join(source, "icon.svg"), path.join(out, "icon.svg"));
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

async function buildThemes(targetDistDir = "dist", env = process.env, clean = false) {
  const args = [path.join(root, "scripts", "build-themes.ts"), "--dist", targetDistDir];
  if (clean) args.push("--clean");
  await runSequence([[resolveBin("tsx"), args]], env);
}

async function buildDesktopUpdater(targetDistDir = "dist", product = null) {
  const outDir = path.join(targetDistDir, "desktop");
  fs.rmSync(outDir, { recursive: true, force: true });
  if (!product?.update) {
    return;
  }
  await build({
    entryPoints: ["desktop/updater.ts"],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node22",
    external: ["electron"],
    outfile: path.join(outDir, "updater.cjs"),
  });
}

async function buildCore(buildPaths, buildEnv, product, roamerDefine, { includeClient = true, includeServer = true } = {}) {
  writeComplianceArtifacts({ writeRootDocs: false });
  await buildPluginWorker(buildPaths.distDir);
  if (includeServer) {
    await buildCli(buildPaths.distDir, roamerDefine);
    await buildDesktopUpdater(buildPaths.distDir, product);
  }
  if (includeClient) {
    await runSequence([[resolveBin("vite"), ["build"]]], buildEnv);
  }
  if (includeServer) {
    const entries = ["index", "mcp", "hook-bridge"];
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
  }
  if (product && buildPaths) writeResolvedProductArtifacts(root, product, buildPaths);
}

const task = process.argv[2] || "";
const cliOpts = parseProductCliArgs(process.argv.slice(3));
const needsProduct = ["build:plugins", "build", "build:core", "build:client", "build:server", "build:themes", "desktop", "desktop:build"].includes(task);
const resolvedProduct = needsProduct
  ? await promptInteractiveProductConfig({
      rootDir: root,
      cliOpts,
      isDesktopBuild: task === "desktop:build",
    })
  : null;
const product = resolvedProduct?.product ?? null;
const buildPaths = resolvedProduct?.paths ?? null;
const cleanupOpts = resolvedProduct?.cleanupOpts ?? {
  clean: cliOpts.clean,
  cleanRelease: cliOpts.cleanRelease,
  cleanAll: cliOpts.cleanAll,
  keepRelease: cliOpts.keepRelease,
};
const buildEnv = product && buildPaths
  ? {
      ...process.env,
      ROAMER_PROFILE: resolvedProduct.profileId,
      ...(cliOpts.configPath ? { ROAMER_CONFIG: cliOpts.configPath } : {}),
      ROAMER_OUT_DIR: buildPaths.relOutRoot,
      ROAMER_PRODUCT_JSON: JSON.stringify(product),
      ROAMER_DIST_DIR: buildPaths.distDir,
      ROAMER_CLIENT_OUT_DIR: path.join(buildPaths.distDir, "client"),
      ROAMER_RESOLVED_PRODUCT_PATH: buildPaths.resolvedProductPath,
    }
  : process.env;
const roamerDefine = product ? { __ROAMER_PRODUCT__: JSON.stringify(product) } : undefined;

if (task === "build:plugins") {
  const targetDistDir = cliOpts.profile || cliOpts.configPath || cliOpts.outDir ? buildPaths.distDir : "dist";
  if (cliOpts.cleanAll) {
    applyBuildCleanup(root, resolveBuildPaths(root), { cleanAll: true });
  }
  await buildPlugins(targetDistDir, { version: product.version, bundledPlugins: product.bundledPlugins });
  console.log(`Built ${targetDistDir}/plugins`);
} else if (task === "build:themes") {
  const hasTargetProfile = Boolean(cliOpts.profile || cliOpts.configPath || cliOpts.outDir);
  const targetDistDir = hasTargetProfile ? buildPaths.distDir : "dist";
  if (cliOpts.cleanAll) {
    applyBuildCleanup(root, resolveBuildPaths(root), { cleanAll: true });
  }
  await buildThemes(targetDistDir, buildEnv, cliOpts.clean);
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
} else if (task === "build:core") {
  applyBuildCleanup(root, buildPaths, cleanupOpts, { isDesktopBuild: false });
  await buildCore(buildPaths, buildEnv, product, roamerDefine, { includeClient: true, includeServer: true });
} else if (task === "build:client") {
  applyBuildCleanup(root, buildPaths, cleanupOpts, { isDesktopBuild: false });
  await buildCore(buildPaths, buildEnv, product, roamerDefine, { includeClient: true, includeServer: false });
} else if (task === "build:server" || task === "build") {
  applyBuildCleanup(root, buildPaths, cleanupOpts, { isDesktopBuild: false });
  await buildPlugins(buildPaths.distDir, {
    version: product.version,
    bundledPlugins: product.bundledPlugins,
  });
  if (task === "build") {
    await buildThemes(buildPaths.distDir, buildEnv);
  }
  await buildCore(buildPaths, buildEnv, product, roamerDefine, {
    includeClient: task === "build",
    includeServer: true,
  });
} else if (task === "desktop") {
  if (cleanupOpts.cleanAll || cleanupOpts.clean || cleanupOpts.cleanRelease) {
    applyBuildCleanup(root, buildPaths, cleanupOpts, { isDesktopBuild: false });
  }
  await buildPlugins(buildPaths.distDir, {
    version: product.version,
    bundledPlugins: product.bundledPlugins,
  });
  const clientHtml = path.join(buildPaths.distDir, "client", "index.html");
  const serverEntry = path.join(buildPaths.distDir, "server", "index.mjs");
  const hasExplicitProduct = Boolean(
    cliOpts.profile || cliOpts.configPath || cliOpts.dataFolder || cliOpts.outDir || cliOpts.shareData || cliOpts.isolateData || cliOpts.select,
  );
  if (
    hasExplicitProduct ||
    cleanupOpts.clean ||
    cleanupOpts.cleanAll ||
    !fs.existsSync(clientHtml) ||
    !fs.existsSync(serverEntry) ||
    !fs.existsSync(path.join(buildPaths.distDir, "server", "hook-bridge.mjs"))
  ) {
    await runSequence([
      [process.execPath, [path.join(root, "scripts", "tasks.mjs"), "build", "--no-prompt", "--keep-release", "--out-dir", buildPaths.relOutRoot]],
    ], buildEnv);
  }
  if (product && buildPaths) writeResolvedProductArtifacts(root, product, buildPaths);
  const electronArgs = ["."];
  if (process.argv.includes("--tray")) electronArgs.push("--tray");
  if (process.argv.includes("--background")) electronArgs.push("--background");
  await runSequence([[resolveBin("electron"), electronArgs]], buildEnv);
} else if (task === "desktop:build") {
  const cleaned = applyBuildCleanup(root, buildPaths, cleanupOpts, { isDesktopBuild: true });
  if (cleaned.action !== "none") {
    console.log(`[cleanup] action=${cleaned.action} (${cleaned.removed.map((p) => path.relative(root, p)).join(", ") || "already empty"})`);
  }
  await runSequence([
    [process.execPath, [path.join(root, "scripts", "tasks.mjs"), "build", "--no-prompt", "--keep-release", "--out-dir", buildPaths.relOutRoot]],
    [process.execPath, [path.join(root, "scripts", "build-installer-webview2.mjs"), "--out-dir", buildPaths.relOutRoot]],
  ], buildEnv);
  if (product && buildPaths) writeResolvedProductArtifacts(root, product, buildPaths);
  await runSequence([
    [resolveBin("electron-builder"), ["--config", buildPaths.builderConfigPath, "--win", "nsis", "--publish", "never"]],
  ], buildEnv);
} else if (task === "test") {
  await buildPlugins("dist");
  await buildThemes("dist");
  await buildCli("dist");
  await build({
    entryPoints: ["server/mcp.ts", "server/hook-bridge.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["node:sqlite"],
    mainFields: ["module", "main"],
    outdir: path.join("dist", "server"),
    outExtension: { ".js": ".mjs" },
  });
  const collectTestsRecursive = (absDir, relPrefix) => {
    const out = [];
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const nextAbs = path.join(absDir, entry.name);
      const nextRel = path.posix.join(relPrefix, entry.name);
      if (entry.isDirectory()) {
        out.push(...collectTestsRecursive(nextAbs, nextRel));
      } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
        out.push(nextRel);
      }
    }
    return out;
  };
  const explicitTargets = process.argv
    .slice(3)
    .filter((arg) => !arg.startsWith("-") && arg.endsWith(".test.ts"))
    .map((arg) => arg.replace(/\\/g, "/"));
  const testFiles =
    explicitTargets.length > 0
      ? explicitTargets
      : collectTestsRecursive(path.join(root, "tests"), "tests").sort((a, b) => a.localeCompare(b));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-tests-"));
  const appData = path.join(home, "AppData", "Roaming");
  const localAppData = path.join(home, "AppData", "Local");
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  try {
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: appData,
      LOCALAPPDATA: localAppData,
      ARCHIVE_DATA_DIR: home,
    };
    for (const key of ["CODEX_HOME", "CLAUDE_HOME", "AGY_DIR", "ANTIGRAVITY_DIR", "AISTUDIO_ARCHIVE_DIR", "ARCHIVE_DIR"]) {
      env[key] = path.join(home, key);
    }
    process.exitCode = await runCommand(
      resolveBin("tsx"),
      ["--import", "./tests/support/vue-sfc-loader.mjs", "--test", ...testFiles],
      env,
    );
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

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function parseArgs(argv) {
  const opts = {
    skipInstaller: false,
    allowDirty: false,
    keep: false,
    tag: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--skip-installer") {
      opts.skipInstaller = true;
    } else if (arg === "--allow-dirty") {
      opts.allowDirty = true;
    } else if (arg === "--keep") {
      opts.keep = true;
    } else if (arg === "--tag" && argv[i + 1]) {
      opts.tag = argv[++i].trim();
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "用法: node scripts/simulate-release-ci.mjs [选项]",
          "",
          "在临时目录以 GitHub Actions (windows-latest) 的隔离环境与检出规则完整演练发布构建：",
          "  --skip-installer   只跑干净检出 + npm ci + check + test + build（跳过 NSIS 打包，适合日常快检）",
          "  --allow-dirty      允许工作区存在未提交改动（仍仅克隆已提交的 HEAD，与 CI 行为一致）",
          "  --keep             保留临时仿真目录，方便检查产物与 RELEASE_NOTES.md",
          "  --tag <vX.Y.Z>     模拟指定 Tag（默认 v<package.json version>）",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      console.error(`[ci:sim] 未知参数: ${arg}`);
      process.exit(1);
    }
  }
  return opts;
}

function gitOutput(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).replace(/[\r\n]+$/, "");
}

function runStep(label, command, args, options) {
  const startedAt = Date.now();
  console.log(`\n========== [${label}] ==========`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: "inherit",
      shell: Boolean(options.shell),
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      if (code === 0) {
        console.log(`[ci:sim] PASS: ${label} (${elapsedSec}s)`);
        resolve(Number(elapsedSec));
      } else {
        reject(new Error(`Step "${label}" failed with exit code ${code ?? 1} (${elapsedSec}s)`));
      }
    });
  });
}

function parseRepoSlug(pkg) {
  const raw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url || "";
  const match = String(raw).match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i);
  return match ? match[1] : "MichaelCookies/chat-roamer";
}

function buildIsolatedCiEnv(fakeHome, simulatedTag, repoSlug) {
  const hostLocalAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const hostAppData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");

  const env = { ...process.env };
  // 显式清空发布凭证，避免隐式触发 GitHub 发布（复现无 GH_TOKEN 的构建阶段）
  for (const secretKey of [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "ELECTRON_BUILDER_PUBLISH",
    "CSC_LINK",
    "WIN_CSC_LINK",
    "CSC_KEY_PASSWORD",
    "WIN_CSC_KEY_PASSWORD",
  ]) {
    delete env[secretKey];
  }

  // 复用本机已下载的包/二进制缓存加速演练，同时隔离全部用户目录
  const npmCache = [
    process.env.NPM_CONFIG_CACHE,
    path.join(hostLocalAppData, "npm-cache"),
    path.join(hostAppData, "npm-cache"),
  ].find((dir) => dir && fs.existsSync(dir));
  if (npmCache) {
    env.NPM_CONFIG_CACHE = npmCache;
  }

  const electronCache =
    process.env.ELECTRON_CACHE || path.join(hostLocalAppData, "electron", "Cache");
  if (fs.existsSync(electronCache)) {
    env.ELECTRON_CACHE = electronCache;
  }

  const builderCache =
    process.env.ELECTRON_BUILDER_CACHE || path.join(hostLocalAppData, "electron-builder", "Cache");
  if (fs.existsSync(builderCache)) {
    env.ELECTRON_BUILDER_CACHE = builderCache;
  }

  const fakeRoaming = path.join(fakeHome, "AppData", "Roaming");
  const fakeLocal = path.join(fakeHome, "AppData", "Local");
  fs.mkdirSync(fakeRoaming, { recursive: true });
  fs.mkdirSync(fakeLocal, { recursive: true });

  env.HOME = fakeHome;
  env.USERPROFILE = fakeHome;
  env.APPDATA = fakeRoaming;
  env.LOCALAPPDATA = fakeLocal;
  env.ARCHIVE_DATA_DIR = path.join(fakeHome, "roamer-data");
  for (const key of [
    "CODEX_HOME",
    "CLAUDE_HOME",
    "AGY_DIR",
    "ANTIGRAVITY_DIR",
    "AISTUDIO_ARCHIVE_DIR",
    "ARCHIVE_DIR",
  ]) {
    env[key] = path.join(fakeHome, key);
  }

  // 完整注入 GitHub Actions Tag 构建环境变量
  env.CI = "true";
  env.GITHUB_ACTIONS = "true";
  env.GITHUB_REF = `refs/tags/${simulatedTag}`;
  env.GITHUB_REF_NAME = simulatedTag;
  env.GITHUB_REPOSITORY = repoSlug;

  return env;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rootDir = process.cwd();
  const totalStart = Date.now();

  const dirty = gitOutput(["status", "--porcelain"], rootDir);
  if (dirty) {
    if (!opts.allowDirty) {
      console.error("[ci:sim] 检测到未提交修改，GitHub Actions 只会构建已提交内容：");
      console.error(dirty);
      console.error("\n请先提交修改后再运行，或显式传入 --allow-dirty 仅演练当前 HEAD。");
      process.exit(1);
    }
    console.warn("[ci:sim] 警告：已启用 --allow-dirty，本次仅演练已提交的 HEAD，未提交改动不会进入构建。");
  }

  const headSha = gitOutput(["rev-parse", "HEAD"], rootDir);
  const shortSha = headSha.slice(0, 7);
  const simRoot = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-ci-sim-"));
  const repoDir = path.join(simRoot, "repo");
  const fakeHome = path.join(simRoot, "home");

  console.log(`[ci:sim] HEAD: ${shortSha}`);
  console.log(`[ci:sim] 临时沙盒目录: ${simRoot}`);

  let failed = false;
  try {
    // 使用 core.autocrlf=true 克隆，精准复现 GitHub Actions windows-latest 检出行为
    await runStep(
      "Checkout clean copy (core.autocrlf=true)",
      "git",
      ["clone", "--no-hardlinks", "-c", "core.autocrlf=true", rootDir, repoDir],
      { cwd: simRoot, env: process.env },
    );
    await runStep("Detach at exact HEAD", "git", ["-C", repoDir, "checkout", "--detach", headSha], {
      cwd: simRoot,
      env: process.env,
    });

    const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, "package.json"), "utf8"));
    const version = String(pkg.version || "").trim();
    if (!version) {
      throw new Error("package.json version is empty");
    }
    const simulatedTag = opts.tag || `v${version}`;
    const expectedTag = `v${version}`;
    if (simulatedTag !== expectedTag) {
      throw new Error(`Simulated tag '${simulatedTag}' does not match package.json version '${expectedTag}'`);
    }

    // 校验 .gitattributes 生效：关键文档与配置在 core.autocrlf=true 下仍保持 LF
    for (const checkFile of ["PRIVACY.md", "package.json", ".github/workflows/release.yml"]) {
      const fullPath = path.join(repoDir, checkFile);
      if (fs.existsSync(fullPath)) {
        const raw = fs.readFileSync(fullPath, "utf8");
        if (raw.includes("\r\n")) {
          throw new Error(
            `Checkout EOL drift detected in ${checkFile} (got CRLF under core.autocrlf=true; check .gitattributes)`,
          );
        }
      }
    }
    console.log(`[ci:sim] 换行符检查通过 (LF pinned under core.autocrlf=true), Tag=${simulatedTag}`);

    const ciEnv = buildIsolatedCiEnv(fakeHome, simulatedTag, parseRepoSlug(pkg));
    if (opts.skipInstaller) {
      // --skip-installer 仅演练检出/类型检查/测试/核心构建，不打包桌面端，跳过 Electron 二进制 postinstall 下载
      ciEnv.ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
    }
    const useShell = process.platform === "win32";

    await runStep("npm ci (--prefer-offline)", "npm", ["ci", "--prefer-offline"], {
      cwd: repoDir,
      env: ciEnv,
      shell: useShell,
    });
    await runStep("Typecheck (npm run check)", "npm", ["run", "check"], {
      cwd: repoDir,
      env: ciEnv,
      shell: useShell,
    });
    await runStep("Automated tests (npm test)", "npm", ["test"], {
      cwd: repoDir,
      env: ciEnv,
      shell: useShell,
    });

    if (opts.skipInstaller) {
      await runStep("Full build (npm run build)", "npm", ["run", "build"], {
        cwd: repoDir,
        env: ciEnv,
        shell: useShell,
      });
      await runStep(
        "Verify release notes entry",
        process.execPath,
        ["scripts/extract-release-notes.mjs", "--version", version],
        { cwd: repoDir, env: ciEnv },
      );
    } else {
      await runStep(
        "Build Windows NSIS installer",
        process.execPath,
        ["scripts/tasks.mjs", "desktop:build", "--profile", "default", "--no-prompt", "--clean", "--release"],
        { cwd: repoDir, env: ciEnv },
      );
      await runStep(
        "Verify release artifacts & notes",
        process.execPath,
        ["scripts/verify-release-artifacts.mjs", "--version", version, "--tag", simulatedTag, "--require-notes"],
        { cwd: repoDir, env: ciEnv },
      );
    }

    const totalSec = ((Date.now() - totalStart) / 1000).toFixed(1);
    console.log(`\n[ci:sim] 全部阶段通过（耗时 ${totalSec}s），可以放心推送 ${simulatedTag}。`);
  } catch (err) {
    failed = true;
    console.error(`\n[ci:sim] FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  } finally {
    if (opts.keep) {
      console.log(`[ci:sim] 已按 --keep 保留仿真目录: ${simRoot}`);
    } else {
      try {
        fs.rmSync(simRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (cleanupErr) {
        console.warn(`[ci:sim] 清理临时目录失败 (${simRoot}): ${String(cleanupErr)}`);
      }
    }
    if (failed && opts.keep) {
      console.log(`[ci:sim] 可前往 ${repoDir} 排查失败现场。`);
    }
  }
}

main();

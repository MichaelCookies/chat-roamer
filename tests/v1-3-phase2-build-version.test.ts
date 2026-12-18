import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  applyBuildCleanup,
  parseProductCliArgs,
  readPackageVersion,
  resolveBuildPaths,
  resolveProductConfig,
} from "../scripts/product-config.mjs";

const ROOT = process.cwd();

function createProjectFixture(t: test.TestContext, version = "1.3.0"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-p2-build-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "chat-roamer", version }, null, 2), "utf-8");
  fs.writeFileSync(
    path.join(dir, "product.json"),
    JSON.stringify(
      {
        appId: "com.michaelcookies.chatroamer",
        packageName: "chat-roamer",
        productName: "会话漫游机",
        englishName: "ChatRoamer",
        artifactPrefix: "ChatRoamer",
        dataFolderName: "ChatRoamer",
        description: "测试版本派生与构建清理",
        author: "Michael Cookies",
        copyrightYear: "2026",
      },
      null,
      2,
    ),
    "utf-8",
  );
  return dir;
}

test("Phase 2: Git version derivation handles non-Git, clean repo, dirty repo, --version-meta=none, and --release guard", (t) => {
  // 1. Directory without .git degrades gracefully to base SemVer
  const nonGitDir = createProjectFixture(t, "1.3.0");
  const nonGit = resolveProductConfig({ rootDir: nonGitDir, env: {} });
  assert.equal(nonGit.product.version, "1.3.0");
  assert.equal(nonGit.product.displayVersion, "1.3.0");
  assert.equal(nonGit.product.gitCommit, null);
  assert.equal(nonGit.product.gitDirty, false);

  // 2. Clean temporary git repo derives <version>+g<shortSha>
  const gitDir = createProjectFixture(t, "1.3.0");
  const gitOpts = { cwd: gitDir, encoding: "utf-8" as const, windowsHide: true };
  assert.equal(spawnSync("git", ["init"], gitOpts).status, 0);
  assert.equal(spawnSync("git", ["config", "user.email", "test@example.com"], gitOpts).status, 0);
  assert.equal(spawnSync("git", ["config", "user.name", "Test User"], gitOpts).status, 0);
  assert.equal(spawnSync("git", ["add", "."], gitOpts).status, 0);
  assert.equal(spawnSync("git", ["commit", "-m", "init"], gitOpts).status, 0);

  const cleanResolved = resolveProductConfig({ rootDir: gitDir, release: true, env: {} });
  assert.equal(cleanResolved.product.version, "1.3.0");
  assert.match(cleanResolved.product.displayVersion || "", /^1\.3\.0\+g[0-9a-f]{7}$/);
  assert.equal(cleanResolved.product.gitDirty, false);

  // 3. Dirty working tree appends .dirty, respects --version-meta=none, and blocks --release
  fs.writeFileSync(path.join(gitDir, "dirty.txt"), "changed", "utf-8");
  const dirtyResolved = resolveProductConfig({ rootDir: gitDir, env: {} });
  assert.match(dirtyResolved.product.displayVersion || "", /^1\.3\.0\+g[0-9a-f]{7}\.dirty$/);
  assert.equal(dirtyResolved.product.gitDirty, true);

  const noMeta = resolveProductConfig({ rootDir: gitDir, versionMeta: "none", env: {} });
  assert.equal(noMeta.product.displayVersion, "1.3.0");

  assert.throws(
    () => resolveProductConfig({ rootDir: gitDir, release: true, env: {} }),
    /工作区干净/,
  );

  const parsedArgs = parseProductCliArgs(
    ["--version-meta=none", "--release", "--clean", "--keep-release"],
    {},
  );
  assert.equal(parsedArgs.versionMeta, "none");
  assert.equal(parsedArgs.release, true);
  assert.equal(parsedArgs.clean, true);
  assert.equal(parsedArgs.keepRelease, true);
});

test("Phase 2: applyBuildCleanup isolates profiles and clears desktop release artifacts by default", (t) => {
  const dir = createProjectFixture(t, "1.3.0");
  const populate = () => {
    for (const p of ["alpha", "beta"]) {
      fs.mkdirSync(path.join(dir, "build", p, "dist", "client"), { recursive: true });
      fs.mkdirSync(path.join(dir, "build", p, "release"), { recursive: true });
      fs.writeFileSync(path.join(dir, "build", p, "dist", "client", "index.html"), "<html></html>");
      fs.writeFileSync(path.join(dir, "build", p, "release", "old-installer.exe"), "bin");
    }
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.mkdirSync(path.join(dir, "release"), { recursive: true });
  };

  populate();
  const alphaPaths = resolveBuildPaths(dir, "alpha");
  const resDefaultDesktop = applyBuildCleanup(dir, alphaPaths, {}, { isDesktopBuild: true });
  assert.equal(resDefaultDesktop.action, "clean-release");
  assert.equal(fs.existsSync(path.join(dir, "build", "alpha", "release")), false);
  assert.equal(fs.existsSync(path.join(dir, "build", "alpha", "dist", "client", "index.html")), true);
  assert.equal(fs.existsSync(path.join(dir, "build", "beta", "release", "old-installer.exe")), true);

  populate();
  const resKeep = applyBuildCleanup(dir, alphaPaths, { keepRelease: true }, { isDesktopBuild: true });
  assert.equal(resKeep.action, "none");
  assert.equal(fs.existsSync(path.join(dir, "build", "alpha", "release", "old-installer.exe")), true);

  const resClean = applyBuildCleanup(dir, alphaPaths, { clean: true }, { isDesktopBuild: false });
  assert.equal(resClean.action, "clean");
  assert.equal(fs.existsSync(path.join(dir, "build", "alpha")), false);
  assert.equal(fs.existsSync(path.join(dir, "build", "beta", "release", "old-installer.exe")), true);

  const resAll = applyBuildCleanup(dir, alphaPaths, { cleanAll: true }, { isDesktopBuild: true });
  assert.equal(resAll.action, "clean-all");
  assert.equal(fs.existsSync(path.join(dir, "build")), false);
  assert.equal(fs.existsSync(path.join(dir, "dist")), false);
  assert.equal(fs.existsSync(path.join(dir, "release")), false);
});

test("Phase 2: zero-inject builtin plugin build stamps package version and CLI exposes --version", () => {
  const tasksSrc = fs.readFileSync(path.join(ROOT, "scripts", "tasks.mjs"), "utf-8");
  assert.equal(tasksSrc.includes("inject:"), false);
  assert.equal(fs.existsSync(path.join(ROOT, "plugins", "aistudio", "parser.d.ts")), false);

  const pkgVer = readPackageVersion(ROOT);
  const aistudioManifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "dist", "plugins", "aistudio", "manifest.json"), "utf-8"),
  ) as { version: string };
  const exporterManifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "dist", "plugins", "export-markdown", "manifest.json"), "utf-8"),
  ) as { version: string };
  assert.equal(aistudioManifest.version, pkgVer);
  assert.equal(exporterManifest.version, pkgVer);

  const cliEntry = path.join(ROOT, "dist", "cli", "roamer.mjs");
  const verOut = spawnSync(process.execPath, [cliEntry, "--version", "--json"], {
    cwd: ROOT,
    encoding: "utf-8",
    windowsHide: true,
  });
  assert.equal(verOut.status, 0);
  const parsed = JSON.parse(verOut.stdout) as { version: string; displayVersion: string };
  assert.equal(parsed.version, pkgVer);
  assert.ok(parsed.displayVersion.startsWith(pkgVer));
});

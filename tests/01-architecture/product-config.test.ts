import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  buildElectronBuilderConfig,
  listAvailableProfiles,
  parseProductCliArgs,
  resolveBuildPaths,
  resolveProductConfig,
} from "../../scripts/product-config.mjs";
import { resolveWindowsDesktopDataDirs } from "../../server/runtime-discovery";
import { DEFAULT_PRODUCT_CONFIG, formatProductCopyright } from "../../shared/product";

const ROOT = process.cwd();

function createTempProjectFixture(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-product-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "chat-roamer", version: "1.2.3" }, null, 2),
    "utf-8",
  );
  fs.writeFileSync(
    path.join(dir, "product.json"),
    JSON.stringify({
      appId: "com.michaelcookies.chatroamer",
      packageName: "chat-roamer",
      productName: "会话漫游机",
      englishName: "ChatRoamer",
      artifactPrefix: "ChatRoamer",
      dataFolderName: "ChatRoamer",
      description: "测试描述",
      author: "Michael Cookies",
      copyrightYear: "2026",
    }, null, 2),
    "utf-8",
  );
  fs.mkdirSync(path.join(dir, "configs"), { recursive: true });
  return dir;
}

test("根目录 product.json 与 DEFAULT_PRODUCT_CONFIG 及 electron-builder.yml 基线保持一致", () => {
  const rootProduct = JSON.parse(fs.readFileSync(path.join(ROOT, "product.json"), "utf-8")) as Record<string, unknown>;
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8")) as { version: string };
  assert.equal(rootProduct.appId, DEFAULT_PRODUCT_CONFIG.appId);
  assert.equal(rootProduct.packageName, DEFAULT_PRODUCT_CONFIG.packageName);
  assert.equal(rootProduct.productName, DEFAULT_PRODUCT_CONFIG.productName);
  assert.equal(rootProduct.dataFolderName, DEFAULT_PRODUCT_CONFIG.dataFolderName);
  assert.equal(rootProduct.repositoryUrl, DEFAULT_PRODUCT_CONFIG.repositoryUrl);
  assert.equal(rootPkg.version, DEFAULT_PRODUCT_CONFIG.version);
  assert.equal(formatProductCopyright(DEFAULT_PRODUCT_CONFIG), "©Michael Cookies, 2026");

  const yml = fs.readFileSync(path.join(ROOT, "electron-builder.yml"), "utf-8");
  assert.ok(yml.includes(`appId: ${DEFAULT_PRODUCT_CONFIG.appId}`));
  assert.ok(yml.includes(`productName: ${DEFAULT_PRODUCT_CONFIG.productName}`));
  assert.ok(yml.includes(`shortcutName: ${DEFAULT_PRODUCT_CONFIG.productName}`));
});

test("listAvailableProfiles 与 resolveProductConfig 支持局部覆盖、共享/隔离数据策略及异常校验", (t) => {
  const tmpRoot = createTempProjectFixture(t);
  fs.writeFileSync(
    path.join(tmpRoot, "configs", "alpha.json"),
    JSON.stringify({ productName: "Alpha Public", artifactPrefix: "AlphaPub" }),
    "utf-8",
  );
  fs.writeFileSync(
    path.join(tmpRoot, "configs", "alpha.local.json"),
    JSON.stringify({
      appId: "com.example.alpha",
      packageName: "alpha-roamer",
      productName: "Alpha Local",
      artifactPrefix: "AlphaLocal",
      dataFolderName: "ChatRoamer",
    }),
    "utf-8",
  );
  fs.writeFileSync(
    path.join(tmpRoot, "configs", "sandbox.local.json"),
    JSON.stringify({
      appId: "com.example.sandbox",
      packageName: "sandbox-roamer",
      productName: "Sandbox Edition",
      artifactPrefix: "Roamer-Sandbox",
      dataFolderName: "Roamer-Sandbox",
    }),
    "utf-8",
  );

  const list = listAvailableProfiles(tmpRoot);
  assert.deepEqual(
    list.map((p) => p.id),
    ["default", "alpha", "sandbox"],
  );
  const alphaEntry = list.find((p) => p.id === "alpha");
  assert.equal(alphaEntry?.isLocal, true);
  assert.equal(alphaEntry?.productName, "Alpha Local");

  const shared = resolveProductConfig({ rootDir: tmpRoot, profile: "sandbox", shareData: true, env: {} });
  assert.equal(shared.product.version, "1.2.3");
  assert.equal(shared.product.dataFolderName, "ChatRoamer");

  const isolated = resolveProductConfig({ rootDir: tmpRoot, profile: "alpha", isolateData: true, env: {} });
  assert.equal(isolated.product.dataFolderName, "AlphaLocal");

  const isolatedDefault = resolveProductConfig({ rootDir: tmpRoot, profile: "default", isolateData: true, env: {} });
  assert.equal(isolatedDefault.product.dataFolderName, "ChatRoamer-Isolated");
  assert.equal(isolatedDefault.product.appId, "com.michaelcookies.chatroamer.isolated");

  const customFolder = resolveProductConfig({
    rootDir: tmpRoot,
    profile: "alpha",
    dataFolder: "CustomFolder01",
    env: {},
  });
  assert.equal(customFolder.product.dataFolderName, "CustomFolder01");
  assert.equal(customFolder.paths.relOutRoot, "build/alpha");
  assert.equal(customFolder.paths.relDistDir, "build/alpha/dist");
  assert.equal(customFolder.paths.relReleaseDir, "build/alpha/release");

  const defaultPaths = resolveBuildPaths(tmpRoot, "default");
  assert.equal(defaultPaths.relOutRoot, "build/default");

  const customOut = resolveBuildPaths(tmpRoot, "alpha", "build/custom-o");
  assert.equal(customOut.relOutRoot, "build/custom-o");
  assert.throws(() => resolveBuildPaths(tmpRoot, "alpha", "../outside"), /子目录/);

  const builderCfg = buildElectronBuilderConfig(customFolder.product, customFolder.paths) as {
    appId: string;
    productName: string;
    directories: { output: string };
    files: Array<string | { from: string; to: string; filter?: string[] }>;
    asarUnpack: string[];
    win: { icon: string };
    nsis: {
      shortcutName: string;
      artifactName: string;
      include?: string;
      allowToChangeInstallationDirectory?: boolean;
      installerIcon?: string;
      uninstallerIcon?: string;
    };
    extraMetadata: { name: string; version: string; description: string; author: string };
  };
  assert.equal(builderCfg.appId, "com.example.alpha");
  assert.equal(builderCfg.productName, "Alpha Local");
  assert.equal(builderCfg.directories.output, "build/alpha/release");
  assert.ok(
    builderCfg.files.some(
      (entry) => typeof entry === "object" && entry.from === "build/alpha/dist/server" && entry.to === "dist/server",
    ),
  );
  assert.ok(builderCfg.files.includes("!desktop/*.nsh"));
  assert.ok(builderCfg.asarUnpack.includes("build/alpha/dist/server/**/*"));
  assert.equal(builderCfg.win.icon, "build/alpha/installer-ui/icon.ico");
  assert.equal(builderCfg.nsis.shortcutName, "Alpha Local");
  assert.equal(builderCfg.nsis.artifactName, "AlphaLocal-Setup-${version}.${ext}");
  assert.equal(builderCfg.nsis.include, "build/alpha/roamer-installer-entry.nsh");
  assert.equal(builderCfg.nsis.allowToChangeInstallationDirectory, false);
  assert.equal(builderCfg.nsis.installerIcon, "build/alpha/installer-ui/icon.ico");
  assert.equal(builderCfg.nsis.uninstallerIcon, "build/alpha/installer-ui/icon.ico");
  assert.equal(builderCfg.extraMetadata.name, "alpha-roamer");
  assert.equal(builderCfg.extraMetadata.version, "1.2.3");
  assert.equal(
    builderCfg.extraMetadata.description,
    "Alpha Local",
    "Windows PE FileDescription 应使用紧凑产品名而非长文案描述",
  );
  const defaultBuilderCfg = buildElectronBuilderConfig(
    isolatedDefault.product,
    isolatedDefault.paths,
  ) as {
    extraMetadata: { description: string };
  };
  assert.equal(
    defaultBuilderCfg.extraMetadata.description,
    "会话漫游机 (ChatRoamer)",
    "纯中文产品名应附带英文名以便任务管理器中英文双向检索",
  );

  const nshPath = path.resolve(process.cwd(), "desktop/roamer-installer.nsh");
  assert.ok(fs.existsSync(nshPath), "NSIS 自定义进程清理脚本 desktop/roamer-installer.nsh 必须存在");
  const nshText = fs.readFileSync(nshPath, "utf8");
  assert.ok(nshText.includes("!macro customCheckAppRunning"), "必须定义 customCheckAppRunning 覆盖默认进程检查");
  assert.ok(
    nshText.includes("LaunchElevatedStep2") && nshText.includes("roamer-elevated"),
    "必须通过显式命令行参数拉起提权内层实例直入第 2 步",
  );
  assert.equal(
    nshText.includes("UAC_IsInnerInstance") ||
      nshText.includes("UAC_AsUser_GetGlobalVar") ||
      nshText.includes("UAC_AsUser_ExecShell"),
    false,
    "严禁回退使用脆弱的 UAC_IsInnerInstance / UAC_AsUser_* 跨进程内存同步或在 .onInit 提前误杀运行中的应用",
  );
  assert.equal(
    nshText.includes("RoamerSetupPageLeave") || nshText.includes("RoamerUnWelcomeLeave"),
    false,
    "自建 WebView2 窗口模式下严禁挂载 NSIS 永不触发的 Leave 死回调",
  );
  assert.ok(nshText.includes("!macro customUnInit"), "必须在静默卸载初始化时执行进程清理");
  assert.ok(!nshText.includes("$PowerShellPath") && !nshText.includes("$CmdPath"), "禁止依赖 electron-builder 卸载器未初始化的 $PowerShellPath / $CmdPath 变量");

  assert.throws(
    () => resolveProductConfig({ rootDir: tmpRoot, profile: "alpha", dataFolder: "../evil", env: {} }),
    /dataFolderName/,
  );
  assert.throws(
    () => resolveProductConfig({ rootDir: tmpRoot, profile: "alpha", dataFolder: "a/b", env: {} }),
    /dataFolderName/,
  );
  assert.throws(
    () => resolveProductConfig({ rootDir: tmpRoot, profile: "missing-profile", env: {} }),
    /未找到打包配置 Profile/,
  );

  const hiddenRepoCfg = path.join(tmpRoot, "configs", "norepo.local.json");
  fs.writeFileSync(hiddenRepoCfg, JSON.stringify({ repositoryUrl: "" }), "utf-8");
  const resolvedHiddenRepo = resolveProductConfig({ rootDir: tmpRoot, profile: "norepo", env: {} });
  assert.equal(resolvedHiddenRepo.product.repositoryUrl, "");

  const badRepoCfg = path.join(tmpRoot, "configs", "badrepo.local.json");
  fs.writeFileSync(badRepoCfg, JSON.stringify({ repositoryUrl: "javascript:alert(1)" }), "utf-8");
  assert.throws(
    () => resolveProductConfig({ rootDir: tmpRoot, profile: "badrepo", env: {} }),
    /repositoryUrl/,
  );

  // default 开启 update + 2.0.0-beta1 预发布通道时，overlay Profile 显式设置 update: null 必须彻底剥离自动更新能力
  fs.writeFileSync(
    path.join(tmpRoot, "package.json"),
    JSON.stringify({ name: "chat-roamer", version: "2.0.0-beta1" }, null, 2),
    "utf-8",
  );
  fs.writeFileSync(
    path.join(tmpRoot, "product.json"),
    JSON.stringify(
      {
        appId: "com.michaelcookies.chatroamer",
        packageName: "chat-roamer",
        productName: "会话漫游机",
        englishName: "ChatRoamer",
        artifactPrefix: "ChatRoamer",
        dataFolderName: "ChatRoamer",
        description: "测试描述",
        author: "Michael Cookies",
        copyrightYear: "2026",
        repositoryUrl: "https://github.com/MichaelCookies/chat-roamer",
        update: {
          provider: "github",
          owner: "MichaelCookies",
          repo: "chat-roamer",
          allowPrereleaseChannel: true,
        },
      },
      null,
      2,
    ),
    "utf-8",
  );
  fs.writeFileSync(
    path.join(tmpRoot, "configs", "noupdater.local.json"),
    JSON.stringify(
      {
        appId: "com.example.noupdater",
        packageName: "noupdater",
        productName: "无自动更新版",
        englishName: "NoUpdater",
        artifactPrefix: "NoUpdater",
        dataFolderName: "ChatRoamer",
        update: null,
      },
      null,
      2,
    ),
    "utf-8",
  );

  const defaultWithUpdater = resolveProductConfig({ rootDir: tmpRoot, profile: "default", env: {} });
  assert.equal(defaultWithUpdater.product.version, "2.0.0-beta1");
  assert.equal(defaultWithUpdater.product.update?.provider, "github");
  const defaultUpdaterBuilder = buildElectronBuilderConfig(
    defaultWithUpdater.product,
    defaultWithUpdater.paths,
  ) as {
    publish?: Array<{ provider: string; channel?: string; releaseType?: string }>;
    files: Array<string | { from: string; to: string }>;
    win: { verifyUpdateCodeSignature?: boolean };
  };
  assert.equal(defaultUpdaterBuilder.publish?.[0]?.channel, "beta");
  assert.equal(defaultUpdaterBuilder.publish?.[0]?.releaseType, "prerelease");
  assert.equal(defaultUpdaterBuilder.win.verifyUpdateCodeSignature, false);
  assert.equal(
    defaultUpdaterBuilder.files.some((e) => typeof e === "object" && e.to === "dist/desktop"),
    true,
  );

  const strippedUpdater = resolveProductConfig({ rootDir: tmpRoot, profile: "noupdater", env: {} });
  assert.equal(strippedUpdater.product.version, "2.0.0-beta1");
  assert.equal(strippedUpdater.product.update, undefined, "overlay 设置 update: null 时必须彻底剥离 update 配置");
  const strippedBuilder = buildElectronBuilderConfig(
    strippedUpdater.product,
    strippedUpdater.paths,
  ) as {
    publish?: unknown;
    files: Array<string | { from: string; to: string }>;
    asarUnpack: string[];
    win: { verifyUpdateCodeSignature?: boolean };
  };
  assert.equal(strippedBuilder.publish, undefined);
  assert.equal(strippedBuilder.win.verifyUpdateCodeSignature, undefined);
  assert.equal(
    strippedBuilder.files.some((e) => typeof e === "object" && e.to === "dist/desktop"),
    false,
  );
  assert.equal(
    strippedBuilder.asarUnpack.some((p) => p.includes("desktop/**/*")),
    false,
  );
});

test("parseProductCliArgs 解析参数并在 isolated tmpdir 下支持自定义 dataFolderName 发现候选路径", (t) => {
  const parsed = parseProductCliArgs(
    ["--profile", "dev", "--data-folder=ChatRoamer-Lab", "O=build/dev-lab", "--no-prompt"],
    {},
  );
  assert.equal(parsed.profile, "dev");
  assert.equal(parsed.dataFolder, "ChatRoamer-Lab");
  assert.equal(parsed.outDir, "build/dev-lab");
  assert.equal(parsed.noPrompt, true);

  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-appdata-"));
  t.after(() => fs.rmSync(tmpAppData, { recursive: true, force: true }));
  const customDevDir = path.join(tmpAppData, "CustomPortable");
  const devBase = path.join(tmpAppData, "ChatRoamer-Dev");
  fs.mkdirSync(devBase, { recursive: true });
  fs.writeFileSync(
    path.join(devBase, "storage-config.json"),
    JSON.stringify({ customDataDir: customDevDir }),
    "utf-8",
  );

  const devDirs = resolveWindowsDesktopDataDirs(tmpAppData, "ChatRoamer-Dev");
  assert.deepEqual(devDirs, [
    path.resolve(customDevDir),
    path.join(path.resolve(tmpAppData), "ChatRoamer-Dev", "data"),
    path.join(path.resolve(tmpAppData), "ChatRoamer-Dev"),
  ]);

  const defaultDirs = resolveWindowsDesktopDataDirs(tmpAppData);
  assert.deepEqual(defaultDirs, [
    path.join(path.resolve(tmpAppData), "ChatRoamer", "data"),
    path.join(path.resolve(tmpAppData), "ChatRoamer"),
  ]);
});

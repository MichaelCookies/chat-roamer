import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  buildElectronBuilderConfig,
  buildRoamerInstallerEntryNsh,
  escapeNsisDefineValue,
  resolveBuildPaths,
  resolveProductLogoAsset,
  validateProductConfig,
  writeResolvedProductArtifacts,
} from "../../scripts/product-config.mjs";
import { generateProfileIcons } from "../../scripts/generate-icon.mjs";
import {
  buildInstallerHtmlBundle,
  ensureInstallerNativeTools,
} from "../../scripts/build-installer-webview2.mjs";

const ROOT = process.cwd();

function findCachedMakensis(): {
  makensisPath: string;
  nsisDir: string;
  extraPluginsDir: string;
} | null {
  const candidates = [
    process.env.ELECTRON_BUILDER_CACHE,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "electron-builder", "Cache") : "",
    path.join(os.userInfo().homedir, "AppData", "Local", "electron-builder", "Cache"),
  ].filter(Boolean) as string[];

  const cacheRoot = candidates.find((dir) => fs.existsSync(dir));
  if (!cacheRoot) return null;

  const findSubdir = (parent: string, prefix: string): string | null => {
    const dir = path.join(cacheRoot, parent);
    if (!fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(prefix)) {
        return path.join(dir, entry.name);
      }
    }
    return null;
  };

  const nsisDir = findSubdir("nsis-3.0.4.1", "nsis-3.0.4.1");
  const resDir = findSubdir("nsis-resources-3.4.1", "nsis-resources-3.4.1");
  if (!nsisDir || !resDir) return null;
  const makensisPath = path.join(nsisDir, "Bin", "makensis.exe");
  const extraPluginsDir = path.join(resDir, "plugins", "x86-unicode");
  if (!fs.existsSync(makensisPath) || !fs.existsSync(extraPluginsDir)) return null;
  return { makensisPath, nsisDir, extraPluginsDir };
}

test("默认 public/logo.svg 为真矢量像素立体 CRC 图标，且 product.logo 槽位支持自定义 SVG/PNG 并拦截越界与脚本注入", (t) => {
  const defaultSvgPath = path.join(ROOT, "public", "logo.svg");
  assert.ok(fs.existsSync(defaultSvgPath), "必须提供默认矢量品牌图标 public/logo.svg");
  const svgText = fs.readFileSync(defaultSvgPath, "utf-8");
  assert.ok(svgText.includes("<svg") && svgText.includes('viewBox="0 0 256 256"'));
  assert.equal(
    /<image\b/i.test(svgText) || /data:image\/png/i.test(svgText),
    false,
    "public/logo.svg 必须是真矢量路径/矩形绘制，严禁套壳内嵌位图 base64 冒充 SVG",
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-logo-slot-"));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpRoot, "public"), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, "configs", "assets"), { recursive: true });
  fs.copyFileSync(defaultSvgPath, path.join(tmpRoot, "public", "logo.svg"));
  fs.copyFileSync(path.join(ROOT, "public", "logo.png"), path.join(tmpRoot, "public", "logo.png"));

  // 1. 默认槽位解析到 public/logo.svg
  const baseProd = validateProductConfig({
    appId: "com.example.demo",
    packageName: "demo",
    productName: "演示版",
    englishName: "Demo",
    artifactPrefix: "Demo",
    dataFolderName: "Demo",
    description: "演示",
    author: "Tester",
    copyrightYear: "2026",
    version: "2.0.0-beta1",
    repositoryUrl: "",
  });
  assert.equal(baseProd.logo, "public/logo.svg");
  const resolvedDefaultLogo = resolveProductLogoAsset(tmpRoot, baseProd);
  assert.equal(resolvedDefaultLogo.kind, "svg");
  assert.ok(resolvedDefaultLogo.inlineMarkup?.startsWith("<svg"));
  assert.ok(resolvedDefaultLogo.dataUrl.startsWith("data:image/svg+xml;base64,"));

  // 2. 下游自定义 SVG 槽位：允许 configs/assets/custom.svg
  const customSvg = path.join(tmpRoot, "configs", "assets", "custom.svg");
  fs.writeFileSync(
    customSvg,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="4" y="4" width="56" height="56" rx="14" fill="#0f6cbd"/><circle cx="32" cy="32" r="14" fill="#ffffff"/></svg>',
    "utf-8",
  );
  const customProd = validateProductConfig({
    ...baseProd,
    logo: "configs/assets/custom.svg",
  });
  const resolvedCustom = resolveProductLogoAsset(tmpRoot, customProd);
  assert.equal(resolvedCustom.kind, "svg");
  assert.ok(resolvedCustom.inlineMarkup?.includes("#0f6cbd"));

  // 3. 负向破坏测试：越界路径、远程 URL、不支持后缀、恶意 <script> / onload / foreignObject / javascript: 必须立即报错拦截
  for (const badLogo of [
    "../outside.svg",
    "https://evil.example.com/logo.svg",
    "C:\\Windows\\System32\\cmd.exe",
    "public/logo.exe",
  ]) {
    assert.throws(
      () => validateProductConfig({ ...baseProd, logo: badLogo }),
      /logo/i,
      `非法 logo 配置路径必须抛错: ${badLogo}`,
    );
  }

  for (const [idx, evilSvg] of [
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><iframe></iframe></foreignObject></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect width="10" height="10"/></a></svg>',
  ].entries()) {
    const evilRel = `configs/assets/evil-${idx}.svg`;
    fs.writeFileSync(path.join(tmpRoot, evilRel), evilSvg, "utf-8");
    assert.throws(
      () => resolveProductLogoAsset(tmpRoot, validateProductConfig({ ...baseProd, logo: evilRel })),
      /不安全|禁止|非法|SVG/i,
      `包含活跃脚本或事件处理器的恶意 SVG 必须被拒绝: ${evilSvg}`,
    );
  }
});

test("按 Profile 隔离从 SVG 与 PNG logo 槽位生成合法多尺寸 icon.ico 与 icon.png", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows Direct2D SVG 转 ICO 测试仅在 win32 执行");
    return;
  }
  const tools = await ensureInstallerNativeTools(ROOT);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-ico-gen-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const customSvgPath = path.join(tmpDir, "custom-brand.svg");
  fs.writeFileSync(
    customSvgPath,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect x="8" y="8" width="112" height="112" rx="28" fill="#0f6cbd"/><circle cx="64" cy="64" r="28" fill="#ffffff"/></svg>',
    "utf-8",
  );

  const outA = path.join(tmpDir, "build", "profile-a", "assets");
  const outB = path.join(tmpDir, "build", "profile-b", "assets");

  const resSvg = generateProfileIcons({
    sourceLogoPath: customSvgPath,
    outDir: outA,
    svg2pngExePath: tools.svg2pngExePath,
  });
  const resPng = generateProfileIcons({
    sourceLogoPath: path.join(ROOT, "public", "logo.png"),
    outDir: outB,
    svg2pngExePath: tools.svg2pngExePath,
  });

  for (const res of [resSvg, resPng]) {
    assert.ok(fs.existsSync(res.icoPath));
    assert.ok(fs.existsSync(res.pngPath));
    const icoBuf = fs.readFileSync(res.icoPath);
    assert.equal(icoBuf.readUInt16LE(0), 0);
    assert.equal(icoBuf.readUInt16LE(2), 1, "必须为合法 ICO 类型头 (1)");
    assert.equal(icoBuf.readUInt16LE(4), 5, "必须包含 16/24/32/48/256 五档分辨率");
  }
});

test("WebView2 安装/卸载 HTML 模板契约：Fluent 2 深浅色自适应、标准胶囊 Switch、零外链、零中点与零原生复选框", (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-wv2-html-"));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const product = validateProductConfig({
    appId: "com.michaelcookies.liaonima",
    packageName: "liaonima",
    productName: "聊尼玛",
    englishName: "LiaoNiMa",
    artifactPrefix: "LiaoNiMa",
    dataFolderName: "ChatRoamer",
    description: "本地多源 AI 会话记忆库",
    author: "Michael Cookies",
    copyrightYear: "2026",
    version: "2.0.0-beta1",
    repositoryUrl: "https://github.com/MichaelCookies/chat-roamer",
    logo: "public/logo.svg",
  });

  const outDir = path.join(tmpRoot, "installer-ui");
  const bundle = buildInstallerHtmlBundle({
    rootDir: ROOT,
    product,
    outDir,
  });

  assert.ok(fs.existsSync(bundle.installerHtmlPath));
  assert.ok(fs.existsSync(bundle.uninstallerHtmlPath));

  for (const [label, htmlPath] of [
    ["installer.html", bundle.installerHtmlPath],
    ["uninstaller.html", bundle.uninstallerHtmlPath],
  ] as const) {
    const html = fs.readFileSync(htmlPath, "utf-8");
    assert.ok(html.includes("prefers-color-scheme: dark"), `${label} 必须支持跟随系统深浅色模式`);
    assert.ok(html.includes('role="switch"'), `${label} 开关项必须采用标准胶囊 Switch`);
    assert.ok(html.includes("<svg"), `${label} 必须内联品牌图标槽位 SVG`);
    assert.ok(html.includes("聊尼玛") && html.includes("2.0.0-beta1"));
    assert.equal(html.includes("·"), false, `${label} 严禁使用中间点拼接文案`);
    assert.equal(
      /type=["'](?:checkbox|radio)["']/i.test(html),
      false,
      `${label} 严禁出现原生 checkbox / radio 控件`,
    );
    assert.equal(
      /https?:\/\//i.test(html),
      false,
      `${label} 必须 100% 离线自包含，严禁引用任何远程 CDN 或外链资源`,
    );
  }
});

test("NSIS + WebView2 真实运行时状态真值与异常/禁令矩阵（全程屏幕外无焦点抢占，覆盖 8 组非顺风与破坏边界）", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows NSIS 运行时校验仅在 win32 执行");
    return;
  }
  const nsisEnv = findCachedMakensis();
  if (!nsisEnv) {
    t.skip("当前环境未缓存 electron-builder makensis.exe");
    return;
  }

  // 1. 确保旧版 BMP 贴片脚本已被彻底清退，且入口参数防注入负向校验真实抛错
  assert.equal(
    fs.existsSync(path.join(ROOT, "scripts", "generate-installer-assets.mjs")),
    false,
    "旧版 BMP 位图贴片生成器必须彻底清退，不留冗余尾巴",
  );
  assert.equal(escapeNsisDefineValue('Name "$HOME"', "englishName"), 'Name $\\"$$HOME$\\"');
  assert.throws(
    () => escapeNsisDefineValue('Bad"\n!system "calc.exe"', "englishName"),
    /非法控制字符|换行/,
  );
  assert.throws(
    () =>
      buildRoamerInstallerEntryNsh({
        rootDir: ROOT,
        product: {
          appId: "com.example.x",
          packageName: "x",
          productName: "X",
          englishName: "X",
          artifactPrefix: "X",
          dataFolderName: "../evil",
          description: "X",
          author: "X",
          copyrightYear: "2026",
          version: "2.0.0-beta1",
          repositoryUrl: "",
        },
      }),
    /dataFolderName/,
  );

  // 校验 Profile 构建配置映射
  const tools = await ensureInstallerNativeTools(ROOT);
  assert.ok(fs.existsSync(tools.webview2PluginDllPath), "roamer_webview2.dll 必须成功编译");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-wv2-e2e-"));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpRoot, "desktop"), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, "public"), { recursive: true });
  fs.copyFileSync(
    path.join(ROOT, "desktop", "roamer-installer.nsh"),
    path.join(tmpRoot, "desktop", "roamer-installer.nsh"),
  );
  fs.copyFileSync(
    path.join(ROOT, "public", "logo.svg"),
    path.join(tmpRoot, "public", "logo.svg"),
  );

  const liaonimaPaths = resolveBuildPaths(tmpRoot, "liaonima");
  const liaonimaCfg = buildElectronBuilderConfig(
    validateProductConfig({
      appId: "com.michaelcookies.liaonima",
      packageName: "liaonima",
      productName: "聊尼玛",
      englishName: "LiaoNiMa",
      artifactPrefix: "LiaoNiMa",
      dataFolderName: "ChatRoamer",
      description: "聊尼玛 (LiaoNiMa)",
      author: "Michael Cookies",
      copyrightYear: "2026",
      version: "2.0.0-beta1",
      repositoryUrl: "https://github.com/MichaelCookies/chat-roamer",
      logo: "public/logo.svg",
    }),
    liaonimaPaths,
  ) as {
    win: { icon: string };
    nsis: { include: string; installerIcon: string; uninstallerIcon: string };
  };
  assert.equal(liaonimaCfg.nsis.include, "build/liaonima/roamer-installer-entry.nsh");
  assert.equal(liaonimaCfg.win.icon, "build/liaonima/installer-ui/icon.ico");
  assert.equal(liaonimaCfg.nsis.installerIcon, "build/liaonima/installer-ui/icon.ico");
  assert.equal(liaonimaCfg.nsis.uninstallerIcon, "build/liaonima/installer-ui/icon.ico");

  // 使用全隔离合成包名与数据目录名，杜绝任何测试分支触碰真实 ChatRoamer / liaonima 数据目录
  const product = validateProductConfig({
    appId: "com.chatroamer.e2e.isolated",
    packageName: "roamere2etest",
    productName: "漫游测试版",
    englishName: "RoamerE2E",
    artifactPrefix: "RoamerE2E",
    dataFolderName: "ChatRoamerE2ETestIsolated",
    description: "隔离运行时测试包",
    author: "Tester",
    copyrightYear: "2026",
    version: "2.0.0-beta1",
    repositoryUrl: "",
    logo: "public/logo.svg",
  });
  const paths = resolveBuildPaths(tmpRoot, "e2e");
  generateProfileIcons({
    sourceLogoPath: path.join(tmpRoot, "public", "logo.svg"),
    outDir: paths.installerUiDir,
    svg2pngExePath: tools.svg2pngExePath,
  });
  buildInstallerHtmlBundle({
    rootDir: tmpRoot,
    product,
    outDir: paths.installerUiDir,
  });
  fs.mkdirSync(paths.nsisPluginsX86UnicodeDir, { recursive: true });
  fs.copyFileSync(
    tools.webview2PluginDllPath,
    path.join(paths.nsisPluginsX86UnicodeDir, "roamer_webview2.dll"),
  );
  writeResolvedProductArtifacts(tmpRoot, product, paths);

  // 2. 编译零窗口无控制台 (/target:winexe) 的测试主程序：
  //    - 带 --hold-lock 启动时驻留 30 秒持有 Windows 可执行文件锁（用于测试覆盖升级杀进程解锁）；
  //    - 正常启动（如第 3 步「立即打开」）时在自身目录写下 launched-by-finish-run.txt 后立即静默退出。
  const payloadDir = path.join(tmpRoot, "dummy-app");
  const dummyProductFilename = "RoamerE2EDummyTest";
  const dummyExeName = `${dummyProductFilename}.exe`;
  fs.mkdirSync(payloadDir, { recursive: true });
  const cscExe = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "csc.exe",
  );
  const dummyCsPath = path.join(tmpRoot, "DummyApp.cs");
  fs.writeFileSync(
    dummyCsPath,
    [
      "using System;",
      "using System.IO;",
      "using System.Threading;",
      "class Program {",
      "  static int Main(string[] args) {",
      "    string dir = AppDomain.CurrentDomain.BaseDirectory;",
      "    if (args.Length > 0 && args[0] == \"--hold-lock\") {",
      "      File.WriteAllText(Path.Combine(dir, \"holding-lock.txt\"), \"locked\");",
      "      Thread.Sleep(30000);",
      "      return 0;",
      "    }",
      "    File.WriteAllText(Path.Combine(dir, \"launched-by-finish-run.txt\"), \"launched\");",
      "    return 0;",
      "  }",
      "}",
    ].join("\n"),
    "utf-8",
  );
  const cscRes = spawnSync(
    cscExe,
    ["/nologo", "/target:winexe", `/out:${path.join(payloadDir, dummyExeName)}`, dummyCsPath],
    { cwd: tmpRoot, encoding: "utf-8", windowsHide: true },
  );
  assert.equal(cscRes.status, 0, `编译无窗口测试可执行文件失败: ${cscRes.stdout}\n${cscRes.stderr}`);
  // 附带多块数据使第 2 步进度写入跨越多个计时周期
  for (let i = 0; i < 4; i++) {
    fs.writeFileSync(path.join(payloadDir, `payload-${i}.bin`), Buffer.alloc(256 * 1024, i + 1));
  }

  const testGuid = `e2e00000-0000-4000-8000-${Date.now().toString().slice(-12).padStart(12, "0")}`;
  const cleanTestRegistry = () => {
    const regExe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
    for (const regKey of [
      `HKCU\\Software\\${testGuid}`,
      `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${testGuid}`,
    ]) {
      spawnSync(fs.existsSync(regExe) ? regExe : "reg", ["delete", regKey, "/f"], {
        windowsHide: true,
      });
    }
  };
  t.after(cleanTestRegistry);

  // 全隔离用户目录环境变量（遵守 AGENTS.md Windows 安全边界，绝不触碰真实用户目录）
  const isolatedHome = path.join(tmpRoot, "iso-home");
  const isolatedAppData = path.join(isolatedHome, "AppData", "Roaming");
  const isolatedLocalAppData = path.join(isolatedHome, "AppData", "Local");
  fs.mkdirSync(isolatedAppData, { recursive: true });
  fs.mkdirSync(isolatedLocalAppData, { recursive: true });

  const buildIsolatedEnv = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv => ({
    ...process.env,
    __COMPAT_LAYER: "RunAsInvoker",
    HOME: isolatedHome,
    USERPROFILE: isolatedHome,
    APPDATA: isolatedAppData,
    LOCALAPPDATA: isolatedLocalAppData,
    ROAMER_TEST_APPDATA: isolatedAppData,
    ROAMER_TEST_LOCALAPPDATA: isolatedLocalAppData,
    ROAMER_E2E_HEADLESS: "1",
    ...overrides,
  });

  const nsisTemplatesDir = path.join(ROOT, "node_modules", "app-builder-lib", "templates", "nsis");
  const parseZhMessages = (ymlPath: string): string => {
    const lines = fs.readFileSync(ymlPath, "utf-8").split(/\r?\n/);
    const entries = new Map<string, { en?: string; zh?: string }>();
    let currentKey = "";
    const stripQuotes = (raw: string) => {
      const s = raw.trim();
      if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1);
      }
      return s;
    };
    for (const line of lines) {
      const keyMatch = /^([A-Za-z0-9_]+):\s*$/.exec(line);
      if (keyMatch) {
        currentKey = keyMatch[1];
        entries.set(currentKey, {});
        continue;
      }
      if (!currentKey) continue;
      const langMatch = /^\s+(zh_CN|en):\s*(.+)$/.exec(line);
      if (langMatch) {
        const rec = entries.get(currentKey)!;
        const val = stripQuotes(langMatch[2]).replace(/\\n/g, "$\\r$\\n").replace(/"/g, '$\\"');
        if (langMatch[1] === "zh_CN") rec.zh = val;
        else rec.en = val;
      }
    }
    const out: string[] = [];
    for (const [k, rec] of entries) {
      const val = rec.zh ?? rec.en;
      if (val !== undefined) out.push(`LangString ${k} 2052 "${val}"`);
    }
    return out.join("\n");
  };

  const flagDefs = [
    "updated",
    "force-run",
    "keep-shortcuts",
    "no-desktop-shortcut",
    "delete-app-data",
    "allusers",
    "currentuser",
  ]
    .map((flag) => {
      const varName =
        flag === "allusers"
          ? "isForAllUsers"
          : flag === "currentuser"
            ? "isForCurrentUser"
            : "is" +
              flag[0].toUpperCase() +
              flag.slice(1).replace(/-+(\w)/g, (_m, c: string) => c.toUpperCase());
      return `!macro _${varName} _a _b _t _f\n  \${StdUtils.TestParameter} $R9 "${flag}"\n  StrCmp "$R9" "true" \`\${_t}\` \`\${_f}\`\n!macroend\n!define ${varName} \`"" ${varName} ""\``;
    })
    .join("\n");

  const headerText = [
    `!include "${path.join(nsisTemplatesDir, "include", "StdUtils.nsh")}"`,
    `!addincludedir "${path.join(nsisTemplatesDir, "include")}"`,
    `!addplugindir /x86-unicode "${nsisEnv.extraPluginsDir}"`,
    `!addplugindir /x86-unicode "${paths.nsisPluginsX86UnicodeDir}"`,
    flagDefs,
    `!macro addLangs`,
    `  !insertmacro MUI_LANGUAGE "SimpChinese"`,
    parseZhMessages(path.join(nsisTemplatesDir, "messages.yml")),
    parseZhMessages(path.join(nsisTemplatesDir, "assistedMessages.yml")),
    `!macroend`,
    `!include "${paths.installerEntryNshPath}"`,
  ].join("\n");

  const fullScript = `${headerText}\n${fs.readFileSync(path.join(nsisTemplatesDir, "installer.nsi"), "utf-8")}`;
  const iconPath = path.join(paths.installerUiDir, "icon.ico");
  const uninstallerOut = path.join(tmpRoot, "uninstaller.exe");
  const installerOut = path.join(tmpRoot, "RoamerE2E-Setup-v1.exe");

  const baseDefines = [
    `-DAPP_ID=${product.appId}`,
    `-DAPP_GUID=${testGuid}`,
    `-DUNINSTALL_APP_KEY=${testGuid}`,
    `-DPRODUCT_NAME=${product.productName}`,
    `-DPRODUCT_FILENAME=${dummyProductFilename}`,
    `-DAPP_FILENAME=${product.packageName}`,
    `-DDO_NOT_CREATE_DESKTOP_SHORTCUT`,
    `-DDO_NOT_CREATE_START_MENU_SHORTCUT`,
    `-DAPP_DESCRIPTION=${product.description}`,
    `-DVERSION=${product.version}`,
    `-DPROJECT_DIR=${tmpRoot}`,
    `-DBUILD_RESOURCES_DIR=${paths.installerUiDir}`,
    `-DAPP_PACKAGE_NAME=${product.packageName}`,
    `-DMUI_ICON=${iconPath}`,
    `-DMUI_UNICON=${iconPath}`,
    `-DUNINSTALLER_ICON=${iconPath}`,
    `-DMULTIUSER_INSTALLMODE_ALLOW_ELEVATION`,
    `-DINSTALL_MODE_PER_ALL_USERS_DEFAULT`,
    `-DINSTALL_MODE_PER_ALL_USERS_REQUIRED`,
    `-DSHORTCUT_NAME=${product.productName}`,
    `-DUNINSTALL_DISPLAY_NAME=${product.productName} ${product.version}`,
    `-DCOMPANY_NAME=${product.author}`,
    `-DAPP_BUILD_DIR=${payloadDir}`,
    `-DESTIMATED_SIZE=250880`,
    `-DCOMPRESS=auto`,
  ];

  const runMakensis = (extraArgs: string[], outExe: string) =>
    spawnSync(
      nsisEnv.makensisPath,
      [
        "-WX",
        "-INPUTCHARSET",
        "UTF8",
        ...baseDefines,
        ...extraArgs,
        `-XOutFile "${outExe}"`,
        "-XUnicode true",
        "-",
      ],
      {
        cwd: nsisTemplatesDir,
        env: { ...process.env, NSISDIR: nsisEnv.nsisDir },
        input: fullScript,
        encoding: "utf-8",
      },
    );

  const unRes = runMakensis(
    ["-DBUILD_UNINSTALLER", `-DUNINSTALLER_OUT_FILE=${uninstallerOut}`],
    installerOut,
  );
  assert.equal(
    unRes.status,
    0,
    `makensis -WX 编译卸载器失败:\nSTDOUT:\n${unRes.stdout}\nSTDERR:\n${unRes.stderr}`,
  );
  const genRun = spawnSync(installerOut, [], {
    cwd: tmpRoot,
    windowsHide: true,
    env: buildIsolatedEnv(),
  });
  assert.equal(genRun.status, 0);
  assert.ok(fs.existsSync(uninstallerOut));

  const instRes = runMakensis([`-DUNINSTALLER_OUT_FILE=${uninstallerOut}`], installerOut);
  assert.equal(
    instRes.status,
    0,
    `makensis -WX 编译正式安装器失败:\nSTDOUT:\n${instRes.stdout}\nSTDERR:\n${instRes.stderr}`,
  );
  assert.ok(fs.statSync(installerOut).size > 64 * 1024);

  const readStateLogs = (logPath: string): Array<Record<string, unknown>> => {
    if (!fs.existsSync(logPath)) return [];
    return fs
      .readFileSync(logPath, "utf-8")
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  };

  // [R-8] 静默安装 (/S /D=...) 与静默卸载 (/S _?=...) 无弹窗直通（不依赖 WebView2 运行时亦必须 100% 跑通）
  const silentDir = path.join(tmpRoot, "silent-target");
  const silentInstall = spawnSync(installerOut, ["/currentuser", "/S", `/D=${silentDir}`], {
    cwd: tmpRoot,
    timeout: 20000,
    windowsHide: true,
    env: buildIsolatedEnv(),
  });
  assert.equal(silentInstall.error, undefined);
  assert.equal(silentInstall.status, 0, "静默安装 /S 必须零阻塞退出 0");
  assert.ok(fs.existsSync(path.join(silentDir, dummyExeName)), "静默安装后主程序必须落盘");

  const silentUninstall = spawnSync(
    path.join(silentDir, `Uninstall ${dummyProductFilename}.exe`),
    ["/currentuser", "/S", `_?=${silentDir}`],
    {
      cwd: tmpRoot,
      timeout: 20000,
      windowsHide: true,
      env: buildIsolatedEnv(),
    },
  );
  assert.equal(silentUninstall.error, undefined);
  assert.equal(silentUninstall.status, 0, "静默卸载 /S 必须零阻塞退出 0");
  assert.equal(fs.existsSync(path.join(silentDir, dummyExeName)), false, "静默卸载后主程序必须清除");

  // [R-2] 缺失 WebView2 运行时二选一处理：cancel 立即干净退出 + fallback 解除宿主 #32770 隐身无幽灵进程
  const missingCancelLog = path.join(tmpRoot, "missing-cancel.jsonl");
  const missingCancelRes = spawnSync(installerOut, [], {
    cwd: tmpRoot,
    timeout: 15000,
    windowsHide: true,
    env: buildIsolatedEnv({
      ROAMER_FORCE_MISSING_WEBVIEW2: "1",
      ROAMER_E2E_MISSING_RUNTIME_CHOICE: "cancel",
      ROAMER_E2E_STATE_LOG: missingCancelLog,
    }),
  });
  assert.equal(missingCancelRes.error, undefined, "缺 WebView2 运行时选取消不得挂起");
  const cancelEvents = readStateLogs(missingCancelLog);
  assert.ok(
    cancelEvents.some((e) => e.event === "missingRuntimeChoice" && e.choice === "cancel"),
    "必须真实走进缺失运行时取消分支",
  );

  const psExe = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const fallbackProbeScript = [
    `$ErrorActionPreference = 'Stop'`,
    `Add-Type -TypeDefinition @'`,
    `using System;`,
    `using System.Runtime.InteropServices;`,
    `public static class FallbackProbe {`,
    `  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr p, IntPtr a, string c, IntPtr t);`,
    `  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);`,
    `  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);`,
    `  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);`,
    `  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);`,
    `}`,
    `'@`,
    `$proc = Start-Process -FilePath '${installerOut.replace(/'/g, "''")}' -ArgumentList '/currentuser' -WorkingDirectory '${tmpRoot.replace(/'/g, "''")}' -PassThru`,
    `try {`,
    `  $dlg = [IntPtr]::Zero`,
    `  for ($i = 0; $i -lt 60; $i++) {`,
    `    Start-Sleep -Milliseconds 80`,
    `    $cur = [IntPtr]::Zero`,
    `    while ($true) {`,
    `      $cur = [FallbackProbe]::FindWindowExW([IntPtr]::Zero, $cur, '#32770', [IntPtr]::Zero)`,
    `      if ($cur -eq [IntPtr]::Zero) { break }`,
    `      $wpid = [uint32]0`,
    `      [FallbackProbe]::GetWindowThreadProcessId($cur, [ref]$wpid) | Out-Null`,
    `      if ($wpid -eq [uint32]$proc.Id -and [FallbackProbe]::IsWindowVisible($cur)) { $dlg = $cur; break }`,
    `    }`,
    `    if ($dlg -ne [IntPtr]::Zero) { break }`,
    `  }`,
    `  if ($dlg -eq [IntPtr]::Zero) { throw 'Fallback native #32770 dialog remained cloaked/invisible (zombie process)!' }`,
    `  # Send IDCANCEL (button 2) and auto-confirm MUI abort messagebox if shown`,
    `  [FallbackProbe]::PostMessageW($dlg, 0x0111, [IntPtr]2, [IntPtr]::Zero) | Out-Null`,
    `  for ($j = 0; $j -lt 30; $j++) {`,
    `    if ($proc.HasExited) { break }`,
    `    Start-Sleep -Milliseconds 80`,
    `    $mb = [IntPtr]::Zero`,
    `    while ($true) {`,
    `      $mb = [FallbackProbe]::FindWindowExW([IntPtr]::Zero, $mb, '#32770', [IntPtr]::Zero)`,
    `      if ($mb -eq [IntPtr]::Zero) { break }`,
    `      $mpid = [uint32]0`,
    `      [FallbackProbe]::GetWindowThreadProcessId($mb, [ref]$mpid) | Out-Null`,
    `      if ($mpid -eq [uint32]$proc.Id -and $mb -ne $dlg) {`,
    `        [FallbackProbe]::PostMessageW($mb, 0x0111, [IntPtr]6, [IntPtr]::Zero) | Out-Null`,
    `        [FallbackProbe]::PostMessageW($mb, 0x0111, [IntPtr]1, [IntPtr]::Zero) | Out-Null`,
    `      }`,
    `    }`,
    `  }`,
    `  if (-not $proc.WaitForExit(4000)) { throw 'Fallback installer did not exit after cancel confirmation' }`,
    `} finally {`,
    `  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }`,
    `}`,
  ].join("\n");
  const fallbackLiveRes = spawnSync(
    fs.existsSync(psExe) ? psExe : "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", fallbackProbeScript],
    {
      cwd: tmpRoot,
      encoding: "utf-8",
      windowsHide: true,
      env: buildIsolatedEnv({
        ROAMER_FORCE_MISSING_WEBVIEW2: "1",
        ROAMER_E2E_MISSING_RUNTIME_CHOICE: "fallback",
      }),
    },
  );
  assert.equal(
    fallbackLiveRes.status,
    0,
    `缺 WebView2 运行时回退原生向导可见性与退出校验失败:\n${fallbackLiveRes.stdout}\n${fallbackLiveRes.stderr}`,
  );

  const edgeWv2Dir = path.join(
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    "Microsoft",
    "EdgeWebView",
    "Application",
  );
  if (!fs.existsSync(edgeWv2Dir)) {
    return;
  }

  // [R-1] 非法路径与磁盘空间不足在真实 WebView2 DOM 中的禁用与错误文案拦截
  const invalidDirLog = path.join(tmpRoot, "invalid-dirs.jsonl");
  const invalidDirRes = spawnSync(installerOut, [], {
    cwd: tmpRoot,
    timeout: 20000,
    windowsHide: true,
    env: buildIsolatedEnv({
      ROAMER_E2E_AUTO_FLOW: "1",
      ROAMER_E2E_STEP1_ACTION: "probe_invalid_dirs",
      ROAMER_E2E_STATE_LOG: invalidDirLog,
    }),
  });
  assert.equal(invalidDirRes.error, undefined);
  const invalidEvents = readStateLogs(invalidDirLog);
  const invalidProbe = invalidEvents.find((e) => e.probe === "invalid_dirs");
  assert.ok(invalidProbe, "必须收到真实 WebView2 DOM 非法路径探测回报");
  assert.equal(invalidProbe.badCharDisabled, true, "含非法字符 *? 的路径必须禁用『开始安装』按钮");
  assert.equal(invalidProbe.badCharHasErrClass, true, "非法路径必须挂载 .space-error 警示样式");
  assert.equal(invalidProbe.badDriveDisabled, true, "不存在盘符路径必须禁用『开始安装』按钮");

  const lowSpaceLog = path.join(tmpRoot, "low-space.jsonl");
  const lowSpaceRes = spawnSync(installerOut, [], {
    cwd: tmpRoot,
    timeout: 20000,
    windowsHide: true,
    env: buildIsolatedEnv({
      ROAMER_E2E_AUTO_FLOW: "1",
      ROAMER_E2E_STEP1_ACTION: "probe_insufficient_space",
      ROAMER_E2E_REQUIRED_KB: "99999999999",
      ROAMER_E2E_STATE_LOG: lowSpaceLog,
    }),
  });
  assert.equal(lowSpaceRes.error, undefined);
  const lowSpaceProbe = readStateLogs(lowSpaceLog).find((e) => e.probe === "insufficient_space");
  assert.ok(lowSpaceProbe, "必须收到磁盘空间不足 DOM 探测回报");
  assert.equal(lowSpaceProbe.btnDisabled, true, "可用空间小于所需空间时『开始安装』按钮必须禁用");
  assert.equal(lowSpaceProbe.hasErrClass, true);
  assert.match(String(lowSpaceProbe.readoutText || ""), /磁盘空间不足/);

  // [R-3] UAC 提权取消无损恢复（不误杀运行中的应用、不闪退、原窗口恢复第 1 步切回当前账户完成安装）
  const bystanderDir = path.join(tmpRoot, "bystander-running");
  fs.mkdirSync(bystanderDir, { recursive: true });
  const bystanderExe = path.join(bystanderDir, dummyExeName);
  fs.copyFileSync(path.join(payloadDir, dummyExeName), bystanderExe);
  const bystanderProc = spawn(bystanderExe, ["--hold-lock"], {
    cwd: bystanderDir,
    stdio: "ignore",
    windowsHide: true,
  });
  t.after(() => {
    try {
      bystanderProc.kill();
    } catch {
      /* already terminated */
    }
  });
  for (let i = 0; i < 40 && !fs.existsSync(path.join(bystanderDir, "holding-lock.txt")); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(bystanderProc.exitCode, null, "前置驻留进程必须处于存活占锁态");

  // (3a) 第 1 步点选所有用户触发 UAC 后取消、随后点取消退出向导：运行中的目标程序绝对不能被提前误杀！
  const uacQuitLog = path.join(tmpRoot, "uac-cancel-quit.jsonl");
  const uacQuitRes = spawnSync(installerOut, [], {
    cwd: tmpRoot,
    timeout: 20000,
    windowsHide: true,
    env: buildIsolatedEnv({
      ROAMER_E2E_AUTO_FLOW: "1",
      ROAMER_E2E_SIMULATE_NON_ADMIN: "1",
      ROAMER_E2E_SIMULATE_UAC_CANCEL: "1",
      ROAMER_E2E_STEP1_ACTION: "uac_cancel_then_quit",
      ROAMER_E2E_STATE_LOG: uacQuitLog,
    }),
  });
  assert.equal(uacQuitRes.error, undefined);
  assert.equal(
    bystanderProc.exitCode,
    null,
    "用户在 UAC 弹窗取消并退出向导时，后台正在运行的程序绝不能被提前杀死",
  );
  assert.ok(
    readStateLogs(uacQuitLog).some((e) => e.probe === "uac_pass2_quit"),
    "取消 UAC 后必须在原窗口恢复第 1 步并允许正常取消退出",
  );

  // (3b) 取消 UAC 后在恢复的第 1 步切回「仅为当前账户安装」：进入第 2 步时才关闭旧进程并完成落盘
  const uacCancelInstallDir = path.join(tmpRoot, "uac-recovered-target");
  const uacCancelLog = path.join(tmpRoot, "uac-cancel.jsonl");
  const uacRecoverRes = spawnSync(installerOut, [], {
    cwd: tmpRoot,
    timeout: 25000,
    windowsHide: true,
    env: buildIsolatedEnv({
      ROAMER_E2E_AUTO_FLOW: "1",
      ROAMER_E2E_SIMULATE_NON_ADMIN: "1",
      ROAMER_E2E_SIMULATE_UAC_CANCEL: "1",
      ROAMER_E2E_STEP1_ACTION: "uac_cancel_then_user",
      ROAMER_E2E_TARGET_DIR: uacCancelInstallDir,
      ROAMER_E2E_STATE_LOG: uacCancelLog,
    }),
  });
  assert.equal(uacRecoverRes.error, undefined, `UAC 取消恢复路径异常: ${String(uacRecoverRes.error)}`);
  assert.equal(uacRecoverRes.status, 0, "UAC 取消后切回个人账户安装必须正常退出 0");
  const uacEvents = readStateLogs(uacCancelLog);
  assert.ok(
    uacEvents.some((e) => e.event === "launchElevated" && e.result === "simulated_cancel"),
    "第 1 轮点选所有用户安装必须真实进入 LaunchElevatedStep2 提权分支",
  );
  assert.ok(
    uacEvents.some((e) => e.event === "resumeStep1" && e.pass === 2),
    "取消 UAC 后必须在原窗口无缝恢复第 1 步 (pass=2)",
  );
  assert.ok(fs.existsSync(path.join(uacCancelInstallDir, dummyExeName)), "恢复后切个人账户安装必须成功落盘");
  cleanTestRegistry();

  // [R-4] 提权内层直入第 2 步同构流 (--roamer-elevated=1)：严禁重弹第 1 步初始页，直接冷启动第 2 步 -> 第 3 步完成退出
  const elevatedSimDir = path.join(tmpRoot, "elevated-step2-target");
  const elevatedLog = path.join(tmpRoot, "elevated-step2.jsonl");
  const elevatedRes = spawnSync(
    installerOut,
    ["--roamer-elevated=1", "--roamer-shortcut=0", "/currentuser", `/D=${elevatedSimDir}`],
    {
      cwd: tmpRoot,
      timeout: 25000,
      windowsHide: true,
      env: buildIsolatedEnv({
        ROAMER_E2E_AUTO_FLOW: "1",
        ROAMER_E2E_STATE_LOG: elevatedLog,
      }),
    },
  );
  assert.equal(elevatedRes.error, undefined, `提权内层第 2 步直入测试超时或异常: ${String(elevatedRes.error)}`);
  assert.equal(elevatedRes.status, 0, "提权内层第 2 步直入流程必须以退出码 0 完成");
  const elevatedEvents = readStateLogs(elevatedLog);
  const firstInit = elevatedEvents.find((e) => e.type === "init");
  assert.ok(firstInit, "提权内层必须完成 WebView2 初始化");
  assert.equal(
    firstInit.initialStep,
    2,
    "提权确认后的内层实例必须直入第 2 步 (initialStep=2)，严禁重复弹出第 1 步初始页！",
  );
  assert.ok(
    elevatedEvents.some((e) => e.event === "step3Shown"),
    "第 2 步写入完成后必须自动推进至第 3 步完成页",
  );
  assert.ok(fs.existsSync(path.join(elevatedSimDir, dummyExeName)));
  cleanTestRegistry();

  // [R-5] 第 2 步写入期间高频触发 dragWindow 跨页重入防锁死 + 第 3 步右上角 × (#btn-win-close) 正常退出
  const dragTargetDir = path.join(tmpRoot, "drag-reentrancy-target");
  const dragLog = path.join(tmpRoot, "drag-reentrancy.jsonl");
  const dragRes = spawnSync(installerOut, [], {
    cwd: tmpRoot,
    timeout: 25000,
    windowsHide: true,
    env: buildIsolatedEnv({
      ROAMER_E2E_AUTO_FLOW: "1",
      ROAMER_E2E_STEP1_ACTION: "drag_during_step2",
      ROAMER_E2E_STEP3_ACTION: "win_close",
      ROAMER_E2E_TARGET_DIR: dragTargetDir,
      ROAMER_E2E_STATE_LOG: dragLog,
    }),
  });
  assert.equal(
    dragRes.error,
    undefined,
    `第 2 步拖拽切换第 3 步后点击右上角关闭不得锁死超时: ${String(dragRes.error)}`,
  );
  assert.equal(dragRes.status, 0);
  const dragEvents = readStateLogs(dragLog);
  assert.ok(
    dragEvents.some((e) => e.probe === "step3_finish" && e.action === "win_close"),
    "第 3 步右上角 × 按钮必须能正常触发 postMessage",
  );
  assert.ok(
    dragEvents.some((e) => e.event === "webAction" && e.action === "finishClose"),
    "C++ 宿主必须正常收到 finishClose，无 WebMessageReceived 栈重入死锁",
  );

  // [R-6] 目标程序运行占锁下的覆盖升级 + 个人配置无损保留 + 第 3 步「立即打开」(#btn-finish-run) 真实拉起新程序
  //       使用 dragTargetDir 作为已安装 v1 目录，启动其中主程序持有 Windows 文件锁，然后编译含 v2-added.txt 的 v2 安装包覆盖升级
  const appConfigDir = path.join(isolatedAppData, product.dataFolderName);
  fs.mkdirSync(appConfigDir, { recursive: true });
  const userConfigFile = path.join(appConfigDir, "user-settings.json");
  const configPayload = JSON.stringify({ starred: ["conv-1", "conv-2"], notes: "无损保留校验" });
  fs.writeFileSync(userConfigFile, configPayload, "utf-8");

  const lockedExePath = path.join(dragTargetDir, dummyExeName);
  const lockHolder = spawn(lockedExePath, ["--hold-lock"], {
    cwd: dragTargetDir,
    stdio: "ignore",
    windowsHide: true,
  });
  t.after(() => {
    try {
      lockHolder.kill();
    } catch {
      /* killed by installer */
    }
  });
  for (let i = 0; i < 40 && !fs.existsSync(path.join(dragTargetDir, "holding-lock.txt")); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(lockHolder.exitCode, null, "升级前目标目录下旧主程序必须真实驻留并持有文件锁");

  fs.writeFileSync(path.join(payloadDir, "v2-upgrade-marker.txt"), "v2.0.0-beta1-upgraded", "utf-8");
  const installerV2Out = path.join(tmpRoot, "RoamerE2E-Setup-v2.exe");
  const instV2Res = runMakensis([`-DUNINSTALLER_OUT_FILE=${uninstallerOut}`], installerV2Out);
  assert.equal(instV2Res.status, 0);

  const upgradeLog = path.join(tmpRoot, "upgrade-v2.jsonl");
  const upgradeRes = spawnSync(installerV2Out, [], {
    cwd: tmpRoot,
    timeout: 25000,
    windowsHide: true,
    env: buildIsolatedEnv({
      ROAMER_E2E_AUTO_FLOW: "1",
      ROAMER_E2E_STEP3_ACTION: "run",
      ROAMER_E2E_TARGET_DIR: dragTargetDir,
      ROAMER_E2E_STATE_LOG: upgradeLog,
    }),
  });
  assert.equal(upgradeRes.error, undefined, `占锁覆盖升级测试异常或超时: ${String(upgradeRes.error)}`);
  assert.equal(upgradeRes.status, 0, "占锁覆盖升级点击『立即打开』后必须干净退出 0");
  // spawnSync 阻塞期间 libuv 尚未派发异步 ChildProcess exit 回调，让出事件循环刷新进程退出状态
  for (let i = 0; i < 20 && lockHolder.exitCode === null && lockHolder.signalCode === null; i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(
    lockHolder.exitCode !== null || lockHolder.signalCode !== null,
    "覆盖升级第 2 步必须自动终止占锁的旧版运行进程",
  );
  assert.ok(
    fs.existsSync(path.join(dragTargetDir, "v2-upgrade-marker.txt")),
    "覆盖升级后 v2 新增文件必须成功落盘",
  );
  assert.equal(
    fs.readFileSync(userConfigFile, "utf-8"),
    configPayload,
    "覆盖升级后个人配置与收藏批注文件必须字节级无损保留",
  );
  const upgradeStep1Probe = readStateLogs(upgradeLog).find((e) => e.probe === "step1_start");
  assert.ok(upgradeStep1Probe);
  assert.match(
    String(upgradeStep1Probe.hintText || ""),
    /检测到已安装版本/,
    "检测到已有安装记录时第 1 步必须展示覆盖升级提示文案",
  );

  const launchedMarker = path.join(dragTargetDir, "launched-by-finish-run.txt");
  for (let i = 0; i < 60 && !fs.existsSync(launchedMarker); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(
    fs.existsSync(launchedMarker),
    "第 3 步点击『立即打开』(#btn-finish-run) 必须真实拉起已安装的目标主程序",
  );

  // [R-7] 卸载器缓存清理开关双态真值 (toggle=0 默认保留 vs toggle=1 显式清理) + 四源原始 AI 会话目录绝对禁区
  const updaterCacheDir = path.join(isolatedLocalAppData, `${product.packageName}-updater`);
  fs.mkdirSync(updaterCacheDir, { recursive: true });
  fs.writeFileSync(path.join(updaterCacheDir, "pending.bin"), "cache", "utf-8");

  const aiSourceSentinels = [
    path.join(isolatedHome, ".codex", "sessions", "rollout-1.jsonl"),
    path.join(isolatedHome, ".claude", "projects", "conv-1.jsonl"),
    path.join(isolatedHome, ".gemini", "antigravity", "brain", "transcript.jsonl"),
  ];
  for (const sentinel of aiSourceSentinels) {
    fs.mkdirSync(path.dirname(sentinel), { recursive: true });
    fs.writeFileSync(sentinel, '{"turn":1,"sacred":true}\n', "utf-8");
  }

  // (7a) 默认态卸载（不触碰清理开关，默认关闭）：卸载程序本体，保留应用配置缓存与全部原始 AI 会话
  const unDefaultLog = path.join(tmpRoot, "uninstall-default.jsonl");
  const unDefaultRes = spawnSync(
    path.join(dragTargetDir, `Uninstall ${dummyProductFilename}.exe`),
    [`_?=${dragTargetDir}`],
    {
      cwd: tmpRoot,
      timeout: 25000,
      windowsHide: true,
      env: buildIsolatedEnv({
        ROAMER_E2E_AUTO_FLOW: "1",
        ROAMER_E2E_STATE_LOG: unDefaultLog,
      }),
    },
  );
  assert.equal(unDefaultRes.error, undefined);
  assert.equal(unDefaultRes.status, 0);
  assert.equal(fs.existsSync(lockedExePath), false, "默认卸载后主程序必须被移除");
  assert.equal(
    fs.readFileSync(userConfigFile, "utf-8"),
    configPayload,
    "默认不开启清理开关卸载时，%APPDATA% 个人配置与收藏批注必须完好保留",
  );
  for (const sentinel of aiSourceSentinels) {
    assert.ok(fs.existsSync(sentinel), `卸载绝不可触碰原始 AI 会话文件: ${sentinel}`);
  }

  // (7b) 重新安装后，在卸载向导第 1 步真实点击 #sw-toggle 开启清理缓存：必须清理应用缓存且仍 100% 保护原始 AI 会话
  const reinstallDir = path.join(tmpRoot, "clean-uninstall-target");
  const reinstallRes = spawnSync(installerV2Out, [], {
    cwd: tmpRoot,
    timeout: 25000,
    windowsHide: true,
    env: buildIsolatedEnv({
      ROAMER_E2E_AUTO_FLOW: "1",
      ROAMER_E2E_TARGET_DIR: reinstallDir,
    }),
  });
  assert.equal(reinstallRes.status, 0);
  assert.ok(fs.existsSync(path.join(reinstallDir, dummyExeName)));

  const unCleanLog = path.join(tmpRoot, "uninstall-clean.jsonl");
  const unCleanRes = spawnSync(
    path.join(reinstallDir, `Uninstall ${dummyProductFilename}.exe`),
    [`_?=${reinstallDir}`],
    {
      cwd: tmpRoot,
      timeout: 25000,
      windowsHide: true,
      env: buildIsolatedEnv({
        ROAMER_E2E_AUTO_FLOW: "1",
        ROAMER_E2E_CLICK_TOGGLE: "1",
        ROAMER_E2E_STATE_LOG: unCleanLog,
      }),
    },
  );
  assert.equal(unCleanRes.error, undefined);
  assert.equal(unCleanRes.status, 0);
  assert.equal(fs.existsSync(path.join(reinstallDir, dummyExeName)), false);
  const unCleanStep1 = readStateLogs(unCleanLog).find((e) => e.probe === "step1_start");
  assert.equal(unCleanStep1?.toggleAria, "true", "点击 #sw-toggle 后 aria-checked 必须切换为 true");
  assert.equal(
    fs.existsSync(appConfigDir),
    false,
    "显式开启清理开关卸载后，应用自身 %APPDATA% 配置缓存目录必须被清理",
  );
  assert.equal(
    fs.existsSync(updaterCacheDir),
    false,
    "显式开启清理开关卸载后，应用自身 updater 缓存目录必须被清理",
  );
  for (const sentinel of aiSourceSentinels) {
    assert.equal(
      fs.readFileSync(sentinel, "utf-8"),
      '{"turn":1,"sacred":true}\n',
      `即便开启应用缓存清理开关，原始 AI 会话目录仍必须 100% 字节级完好无损: ${sentinel}`,
    );
  }
});

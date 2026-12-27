import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateProfileIcons } from "./generate-icon.mjs";
import { renderInstallerHtml } from "./installer-html-template.mjs";
import {
  parseProductCliArgs,
  resolveProductConfig,
  resolveProductLogoAsset,
} from "./product-config.mjs";

const WEBVIEW2_NUGET_VERSION = "1.0.2903.40";
const WEBVIEW2_NUGET_URL = `https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/${WEBVIEW2_NUGET_VERSION}`;

const ISOLATION_AWARE_MANIFEST = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="x86"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
</assembly>
`;

function resolvePersistentCacheRoot(rootDir) {
  const realHomeCache = path.join(
    os.userInfo().homedir,
    "AppData",
    "Local",
    "electron-builder",
    "Cache",
  );
  const candidates = [
    process.env.ELECTRON_BUILDER_CACHE,
    fs.existsSync(realHomeCache) ? realHomeCache : "",
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "electron-builder", "Cache")
      : "",
    path.join(rootDir, "build", ".native-cache"),
  ].filter(Boolean);

  const chosen = candidates[0];
  fs.mkdirSync(chosen, { recursive: true });
  return chosen;
}

function locateVcvars32() {
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const vswhere = path.join(pf86, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (fs.existsSync(vswhere)) {
    const res = spawnSync(
      vswhere,
      [
        "-latest",
        "-products",
        "*",
        "-requires",
        "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
        "-property",
        "installationPath",
      ],
      { encoding: "utf-8", windowsHide: true },
    );
    const installDir = (res.stdout || "").trim().split(/\r?\n/)[0]?.trim();
    if (installDir) {
      const candidate = path.join(installDir, "VC", "Auxiliary", "Build", "vcvars32.bat");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    "未找到 MSVC x86 C++ 编译工具链 (vcvars32.bat)，请确认已安装 Visual Studio C++ 桌面开发组件",
  );
}

function ensureWebView2Sdk(cacheRoot) {
  const sdkDir = path.join(cacheRoot, `webview2-sdk-${WEBVIEW2_NUGET_VERSION}`);
  const headerPath = path.join(sdkDir, "build", "native", "include", "WebView2.h");
  const x86LibPath = path.join(sdkDir, "build", "native", "x86", "WebView2LoaderStatic.lib");
  if (fs.existsSync(headerPath) && fs.existsSync(x86LibPath)) {
    return {
      sdkDir,
      includeDir: path.dirname(headerPath),
      x86StaticLibPath: x86LibPath,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-wv2-sdk-"));
  const zipPath = path.join(tmpDir, "webview2.nupkg.zip");
  const extractDir = path.join(tmpDir, "extracted");
  fs.mkdirSync(extractDir, { recursive: true });

  try {
    const sysRoot = process.env.SystemRoot || "C:\\Windows";
    const curlExe = path.join(sysRoot, "System32", "curl.exe");
    const dl = spawnSync(
      fs.existsSync(curlExe) ? curlExe : "curl",
      ["-fsSL", "--retry", "2", "-o", zipPath, WEBVIEW2_NUGET_URL],
      { encoding: "utf-8", windowsHide: true },
    );
    if (dl.status !== 0 || !fs.existsSync(zipPath)) {
      throw new Error(
        `下载官方 Microsoft.Web.WebView2 (${WEBVIEW2_NUGET_VERSION}) SDK 失败: ${(dl.stderr || dl.stdout || "").trim()}`,
      );
    }
    const magic = fs.readFileSync(zipPath).subarray(0, 4);
    if (magic[0] !== 0x50 || magic[1] !== 0x4b) {
      throw new Error("下载的 WebView2 NuGet 包不是有效的 ZIP 归档");
    }

    const tarExe = path.join(sysRoot, "System32", "tar.exe");
    const ex = spawnSync(
      fs.existsSync(tarExe) ? tarExe : "tar",
      ["-xf", zipPath, "-C", extractDir],
      { encoding: "utf-8", windowsHide: true },
    );
    if (ex.status !== 0) {
      throw new Error(`解压 WebView2 SDK 失败: ${(ex.stderr || ex.stdout || "").trim()}`);
    }

    fs.rmSync(sdkDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(sdkDir), { recursive: true });
    fs.cpSync(extractDir, sdkDir, { recursive: true });

    if (!fs.existsSync(headerPath) || !fs.existsSync(x86LibPath)) {
      throw new Error(`WebView2 SDK 目录缺少 WebView2.h 或 WebView2LoaderStatic.lib (${sdkDir})`);
    }
    return {
      sdkDir,
      includeDir: path.dirname(headerPath),
      x86StaticLibPath: x86LibPath,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runBatchLines(lines, cwd) {
  const comspec = process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe";
  const scriptPath = path.join(
    cwd,
    `msvc-run-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.cmd`,
  );
  const content = ["@echo off", "chcp 65001 >nul", ...lines, ""].join("\r\n");
  fs.writeFileSync(scriptPath, content, "utf-8");
  try {
    const res = spawnSync(comspec, ["/d", "/c", scriptPath], {
      cwd,
      encoding: "utf-8",
      windowsHide: true,
    });
    if (res.status !== 0) {
      throw new Error(
        `MSVC 原生编译失败 (exit=${res.status}):\n${(res.stdout || "").trim()}\n${(res.stderr || "").trim()}`,
      );
    }
  } finally {
    fs.rmSync(scriptPath, { force: true });
  }
}

function sha256Short(text) {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 12);
}

export async function ensureInstallerNativeTools(rootDir = process.cwd()) {
  if (process.platform !== "win32") {
    throw new Error("原生 Windows 安装器工具链仅支持在 win32 平台编译");
  }
  const absRoot = path.resolve(rootDir);
  const cacheRoot = resolvePersistentCacheRoot(absRoot);
  const binCacheDir = path.join(cacheRoot, "roamer-installer-native-v1");
  fs.mkdirSync(binCacheDir, { recursive: true });

  const svg2pngCpp = path.join(absRoot, "desktop", "installer-ui", "roamer_svg2png.cpp");
  const wv2Cpp = path.join(absRoot, "desktop", "installer-ui", "roamer_webview2.cpp");

  const svgHash = sha256Short(fs.readFileSync(svg2pngCpp, "utf-8"));
  const wv2Hash = sha256Short(
    `${WEBVIEW2_NUGET_VERSION}\n${ISOLATION_AWARE_MANIFEST}\n${fs.readFileSync(wv2Cpp, "utf-8")}`,
  );

  const svg2pngExePath = path.join(binCacheDir, `roamer_svg2png-${svgHash}.exe`);
  const webview2PluginDllPath = path.join(binCacheDir, `roamer_webview2-${wv2Hash}.dll`);

  const sdk = ensureWebView2Sdk(cacheRoot);

  if (!fs.existsSync(svg2pngExePath) || !fs.existsSync(webview2PluginDllPath)) {
    const vcvars32 = locateVcvars32();
    const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-msvc-"));
    try {
      if (!fs.existsSync(svg2pngExePath)) {
        const tmpExe = path.join(tmpBuildDir, "roamer_svg2png.exe");
        const tmpObj = path.join(tmpBuildDir, "roamer_svg2png.obj");
        runBatchLines(
          [
            `call "${vcvars32}" >nul || exit /b 1`,
            `cl.exe /nologo /utf-8 /O2 /EHsc /MT /W3 /DUNICODE /D_UNICODE "${svg2pngCpp}" /Fe:"${tmpExe}" /Fo:"${tmpObj}" /link /SUBSYSTEM:CONSOLE || exit /b 1`,
          ],
          tmpBuildDir,
        );
        fs.copyFileSync(tmpExe, svg2pngExePath);
      }

      if (!fs.existsSync(webview2PluginDllPath)) {
        const manifestPath = path.join(tmpBuildDir, "roamer_webview2.manifest");
        const rcPath = path.join(tmpBuildDir, "roamer_webview2.rc");
        const resPath = path.join(tmpBuildDir, "roamer_webview2.res");
        const tmpDll = path.join(tmpBuildDir, "roamer_webview2.dll");
        const tmpObj = path.join(tmpBuildDir, "roamer_webview2.obj");

        fs.writeFileSync(manifestPath, ISOLATION_AWARE_MANIFEST, "utf-8");
        fs.writeFileSync(
          rcPath,
          `2 24 "${manifestPath.replace(/\\/g, "\\\\")}"\n`,
          "utf-8",
        );

        runBatchLines(
          [
            `call "${vcvars32}" >nul || exit /b 1`,
            `rc.exe /nologo /fo "${resPath}" "${rcPath}" || exit /b 1`,
            `cl.exe /nologo /utf-8 /O2 /EHsc /MT /W3 /DUNICODE /D_UNICODE /DISOLATION_AWARE_ENABLED=1 /I"${sdk.includeDir}" "${wv2Cpp}" /LD /Fe:"${tmpDll}" /Fo:"${tmpObj}" /link "${resPath}" "${sdk.x86StaticLibPath}" user32.lib gdi32.lib ole32.lib oleaut32.lib shell32.lib shlwapi.lib dwmapi.lib comctl32.lib advapi32.lib || exit /b 1`,
          ],
          tmpBuildDir,
        );
        fs.copyFileSync(tmpDll, webview2PluginDllPath);
      }
    } finally {
      fs.rmSync(tmpBuildDir, { recursive: true, force: true });
    }
  }

  return {
    svg2pngExePath,
    webview2PluginDllPath,
    sdkDir: sdk.sdkDir,
    cacheDir: binCacheDir,
  };
}

export function buildInstallerHtmlBundle({ rootDir = process.cwd(), product, outDir }) {
  const absRoot = path.resolve(rootDir);
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  const installerHtml = renderInstallerHtml({
    mode: "install",
    product,
    rootDir: absRoot,
  });
  const uninstallerHtml = renderInstallerHtml({
    mode: "uninstall",
    product,
    rootDir: absRoot,
  });

  const installerHtmlPath = path.join(absOut, "installer.html");
  const uninstallerHtmlPath = path.join(absOut, "uninstaller.html");
  fs.writeFileSync(installerHtmlPath, installerHtml, "utf-8");
  fs.writeFileSync(uninstallerHtmlPath, uninstallerHtml, "utf-8");

  return {
    installerHtmlPath,
    uninstallerHtmlPath,
  };
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const rootDir = process.cwd();
  const cliOpts = parseProductCliArgs(process.argv.slice(2), process.env);
  const resolved = resolveProductConfig({ rootDir, ...cliOpts, env: process.env });
  const logoAsset = resolveProductLogoAsset(rootDir, resolved.product);
  const tools = await ensureInstallerNativeTools(rootDir);

  const icons = generateProfileIcons({
    sourceLogoPath: logoAsset.absPath,
    outDir: resolved.paths.installerUiDir,
    svg2pngExePath: tools.svg2pngExePath,
  });
  if (resolved.profileId === "default") {
    const legacyAssetsDir = path.join(rootDir, "desktop", "assets");
    fs.mkdirSync(legacyAssetsDir, { recursive: true });
    fs.copyFileSync(icons.pngPath, path.join(legacyAssetsDir, "icon.png"));
    fs.copyFileSync(icons.icoPath, path.join(legacyAssetsDir, "icon.ico"));
  }

  const htmlBundle = buildInstallerHtmlBundle({
    rootDir,
    product: resolved.product,
    outDir: resolved.paths.installerUiDir,
  });

  fs.mkdirSync(resolved.paths.nsisPluginsX86UnicodeDir, { recursive: true });
  const dstDll = path.join(resolved.paths.nsisPluginsX86UnicodeDir, "roamer_webview2.dll");
  fs.copyFileSync(tools.webview2PluginDllPath, dstDll);

  console.log(
    `[installer-webview2] Staged ${path.relative(rootDir, icons.icoPath)}, ${path.relative(rootDir, htmlBundle.installerHtmlPath)}, ${path.relative(rootDir, htmlBundle.uninstallerHtmlPath)}, ${path.relative(rootDir, dstDll)}`,
  );
}

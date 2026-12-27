import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const FLUENT_ICONS_MIT_TEXT = `MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/**
 * 需要纳入运行期开源许可声明的 npm 包（仅采集实际随前端/桌面端交付的运行期组件，不含纯开发测试工具）
 */
const RUNTIME_NPM_SPECS = [
  { pkg: "electron", name: "Electron", category: "platform", fallbackHomepage: "https://www.electronjs.org/" },
  { pkg: "vue", name: "Vue 3", category: "ui", fallbackHomepage: "https://vuejs.org/" },
  { pkg: "vue-router", name: "Vue Router", category: "ui", fallbackHomepage: "https://router.vuejs.org/" },
  { pkg: "@material/material-color-utilities", name: "Material Color Utilities", category: "ui", fallbackHomepage: "https://github.com/material-foundation/material-color-utilities" },
  { pkg: "marked", name: "Marked", category: "runtime", fallbackHomepage: "https://marked.js.org/" },
  { pkg: "highlight.js", name: "highlight.js", category: "runtime", fallbackHomepage: "https://highlightjs.org/" },
  { pkg: "katex", name: "KaTeX", category: "runtime", fallbackHomepage: "https://katex.org/" },
  { pkg: "dompurify", name: "DOMPurify", category: "runtime", fallbackHomepage: "https://github.com/cure53/DOMPurify" },
  { pkg: "fzstd", name: "fzstd", category: "runtime", fallbackHomepage: "https://github.com/101arrowz/fzstd" },
  { pkg: "jsonc-parser", name: "jsonc-parser", category: "runtime", fallbackHomepage: "https://github.com/microsoft/node-jsonc-parser" },
  { pkg: "smol-toml", name: "smol-toml", category: "runtime", fallbackHomepage: "https://github.com/squirrelchat/smol-toml" },
  { pkg: "@mdi/js", name: "Material Design Icons (@mdi/js)", category: "assets", fallbackHomepage: "https://pictogrammers.com/library/mdi/" },
  { pkg: "electron-updater", name: "electron-updater", category: "updater", fallbackHomepage: "https://www.electron.build/auto-update" },
];

function normalizeText(raw) {
  return String(raw || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
}

function readPackageDir(pkgName) {
  return path.join(rootDir, "node_modules", ...pkgName.split("/"));
}

function findLicenseText(pkgDir) {
  if (!fs.existsSync(pkgDir)) return "";
  const entries = fs.readdirSync(pkgDir);
  const candidates = entries
    .filter((name) => /^(?:license|licence|copying)(?:\.(?:md|txt))?$/i.test(name))
    .sort((a, b) => a.length - b.length);
  for (const file of candidates) {
    const full = path.join(pkgDir, file);
    try {
      if (fs.statSync(full).isFile()) {
        const text = normalizeText(fs.readFileSync(full, "utf8"));
        if (text) return text;
      }
    } catch {
      // ignore unreadable license candidate
    }
  }
  return "";
}

function normalizeAuthor(rawAuthor) {
  if (!rawAuthor) return "";
  if (typeof rawAuthor === "string") {
    return rawAuthor.replace(/\s*<[^>]+>\s*/g, " ").replace(/\s*\([^)]+\)\s*/g, " ").replace(/\s+/g, " ").trim();
  }
  if (typeof rawAuthor === "object" && typeof rawAuthor.name === "string") {
    return rawAuthor.name.trim();
  }
  return "";
}

function normalizeHomepage(pkgJson, fallback) {
  if (typeof pkgJson.homepage === "string" && /^https:\/\//i.test(pkgJson.homepage.trim())) {
    return pkgJson.homepage.trim();
  }
  const repoUrl =
    typeof pkgJson.repository === "string"
      ? pkgJson.repository
      : typeof pkgJson.repository?.url === "string"
        ? pkgJson.repository.url
        : "";
  const cleaned = repoUrl
    .replace(/^git\+/, "")
    .replace(/\.git$/i, "")
    .replace(/^git:\/\/github\.com\//i, "https://github.com/");
  if (/^https:\/\//i.test(cleaned)) return cleaned;
  return fallback;
}

function normalizeLicenseSpdx(pkgJson) {
  if (typeof pkgJson.license === "string" && pkgJson.license.trim()) {
    return pkgJson.license.trim();
  }
  if (pkgJson.license && typeof pkgJson.license.type === "string") {
    return pkgJson.license.type.trim();
  }
  return "See License";
}

function extractCopyrightLine(licenseText, authorFallback) {
  const match = licenseText.match(/Copyright[^\n]{0,140}/i);
  if (match) return match[0].trim();
  return authorFallback;
}

export function collectOpenSourceNotices() {
  const rootLicenseText = normalizeText(
    fs.readFileSync(path.join(rootDir, "LICENSE"), "utf8"),
  );
  const productJson = JSON.parse(
    fs.readFileSync(path.join(rootDir, "product.json"), "utf8"),
  );
  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, "package.json"), "utf8"),
  );

  const items = [];

  for (const spec of RUNTIME_NPM_SPECS) {
    const pkgDir = readPackageDir(spec.pkg);
    const pkgJsonPath = path.join(pkgDir, "package.json");
    if (!fs.existsSync(pkgJsonPath)) continue;
    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    const licenseText = findLicenseText(pkgDir);
    const author = normalizeAuthor(pkgJson.author) || extractCopyrightLine(licenseText, spec.name);
    items.push({
      id: spec.pkg,
      name: spec.name,
      version: String(pkgJson.version || "").trim(),
      license: normalizeLicenseSpdx(pkgJson),
      author,
      homepage: normalizeHomepage(pkgJson, spec.fallbackHomepage),
      category: spec.category,
      licenseText:
        licenseText ||
        `${spec.name} (${normalizeLicenseSpdx(pkgJson)})\n${normalizeHomepage(pkgJson, spec.fallbackHomepage)}`,
    });
  }

  // 非 npm 直接打包但内置 SVG 路径的官方图标集（Microsoft Fluent UI System Icons）
  items.push({
    id: "fluentui-system-icons",
    name: "Microsoft Fluent UI System Icons",
    version: "24px Regular/Filled",
    license: "MIT",
    author: "Microsoft Corporation",
    homepage: "https://github.com/microsoft/fluentui-system-icons",
    category: "assets",
    licenseText: FLUENT_ICONS_MIT_TEXT,
  });

  // Windows 安装与卸载向导静态链接的官方 WebView2 Loader SDK
  items.push({
    id: "microsoft-web-webview2",
    name: "Microsoft Edge WebView2 SDK (WebView2LoaderStatic)",
    version: "1.0.2903.40",
    license: "BSD-3-Clause",
    author: "Microsoft Corporation",
    homepage: "https://learn.microsoft.com/microsoft-edge/webview2/",
    category: "platform",
    licenseText: `Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`,
  });

  // Electron 运行时内嵌的底层开源平台声明
  items.push({
    id: "chromium-and-nodejs",
    name: "Chromium & Node.js Runtime",
    version: "Bundled with Electron",
    license: "BSD-3-Clause / MIT",
    author: "The Chromium Authors & OpenJS Foundation",
    homepage: "https://www.chromium.org/",
    category: "platform",
    licenseText:
      "Desktop builds embed Chromium (BSD-3-Clause and other open-source licenses) and Node.js (MIT License) via Electron. Complete third-party notices for Electron's bundled components are also included in LICENSES.chromium.html within the desktop installation directory.",
  });

  return {
    schemaVersion: 1,
    projectLicense: {
      name: `${productJson.productName || "会话漫游机"} (${productJson.englishName || "ChatRoamer"})`,
      spdx: String(rootPkg.license || "MIT"),
      copyright: `Copyright (c) ${productJson.copyrightYear || "2026"} ${productJson.author || "Michael Cookies"}`,
      text: rootLicenseText,
    },
    items,
  };
}

export function renderThirdPartyNoticesMarkdown(manifest) {
  const lines = [
    "# Third-Party Open Source Notices",
    "",
    `${manifest.projectLicense.name} is licensed under the **${manifest.projectLicense.spdx}** License (${manifest.projectLicense.copyright}).`,
    "",
    "This software incorporates the following open-source components:",
    "",
    "| Component | Version | License | Homepage |",
    "| --- | --- | --- | --- |",
  ];
  for (const item of manifest.items) {
    lines.push(`| ${item.name} | ${item.version} | ${item.license} | ${item.homepage} |`);
  }
  lines.push("");
  for (const item of manifest.items) {
    lines.push(
      `---`,
      "",
      `## ${item.name} (${item.version}) — ${item.license}`,
      "",
      `- Homepage: ${item.homepage}`,
      "",
      "```text",
      item.licenseText,
      "```",
      "",
    );
  }
  return lines.join("\n");
}

function renderDefaultPrivacyMarkdown(productJson) {
  const name = productJson.productName || "会话漫游机";
  const english = productJson.englishName || "ChatRoamer";
  const dataFolder = productJson.dataFolderName || "ChatRoamer";
  const hasUpdater = Boolean(productJson.update);
  const author = productJson.author || "Michael Cookies";
  const year = productJson.copyrightYear || "2026";
  const repoLabel = String(productJson.repositoryUrl || "")
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");

  const externalLines = [
    ...(hasUpdater
      ? [
          "- 软件更新与版本说明：本软件会向构建配置指定的更新托管服务（如 GitHub Releases）发起检查与增量下载请求。此类请求不包含本地对话或个人文件，但常规网络连接过程会向托管方传输基础网络元数据（如 IP 地址、请求时间与客户端版本），受对应托管方隐私政策约束。",
        ]
      : []),
    "- 第三方 AI 助手调用：当你通过本软件发起续聊、新建对话或跨助手协作时，实际网络请求由你本机已安装的第三方 AI 助手程序直接发往其对应模型服务商并受其各自隐私条款约束；本软件不代管、不记录也不上传你的第三方账号凭据。",
    "- 外部链接与第三方扩展：仅在你主动点击外部链接或导入外部插件与主题包时访问目标地址；非官方扩展的数据行为由其提供方独立负责。所有外部网络请求均遵循你当前系统的代理设置。",
  ];

  const feedbackLine = repoLabel
    ? `- 如对本软件的数据处理方式有任何疑问或安全反馈，可通过开源仓库（${repoLabel}）提交 Issue 与维护者联系。`
    : "- 如对本软件的数据处理方式有任何疑问或安全反馈，请通过本发行版提供的官方渠道与维护者联系。";

  return [
    `# ${name}（${english}）隐私政策`,
    "",
    "更新日期：2026 年 12 月",
    "",
    `本隐私政策说明${name}桌面端及其内置组件在本机处理数据的方式、外部网络通信边界以及你对个人数据的控制权。`,
    "",
    "## 1. 我们不收集你的个人数据",
    "",
    `- ${name}为纯本地运行的桌面工具，不要求注册或登录账号，开发者不运营用于存储用户对话的云端服务器。`,
    "- 本软件不植入第三方统计 SDK、广告追踪器、使用行为遥测或静默崩溃上报组件，开发者无法查看或获取你的对话内容及本地文件。",
    "",
    "## 2. 本地数据读取与写入范围",
    "",
    `- 对话解析与索引：仅在你启用对应数据源插件后，读取本机对应 AI 客户端的标准存储路径（或你手动指定的目录）以生成全文索引与展示界面；索引、收藏、标签及偏好配置均保存在本机数据目录（默认位于系统用户数据目录下的 ${dataFolder} 文件夹）。`,
    "- 主动触发的写入操作：仅在你明确操作时执行本地写入，包括创建、续跑、重命名或归档会话、导出文档，以及在「MCP 与本地助手连接」中写入或修复已授权客户端的配置文件。",
    "",
    "## 3. 本机回环服务与 MCP 授权边界",
    "",
    "- 本软件内置的本地服务仅绑定本机回环地址（127.0.0.1），不向局域网或公网暴露监听端口。",
    "- 本地 MCP 服务仅在你主动开启并勾选授权数据源后，才允许本机已连接的 AI 助手按所选范围检索上下文或协同会话；你可随时关闭服务、撤回单项来源授权或断开客户端连接。",
    "",
    "## 4. 外部网络通信与第三方服务",
    "",
    ...externalLines,
    "",
    "## 5. 你的控制权与数据清除",
    "",
    "- 你可随时在「插件中心」停用或移除任意对话数据源，也可在「设置」中查看或迁移本软件的数据目录。",
    `- 卸载${name}并手动删除本软件的数据目录即可彻底清除本应用产生的全部索引、缓存与配置，不会删除你原有 AI 客户端中的历史对话文件。`,
    "",
    "## 6. 政策修订与联系反馈",
    "",
    "- 本隐私政策可能随软件功能调整而更新，最新文本将随对应版本离线内置于「关于」页面中。",
    feedbackLine,
    "",
    "---",
    "",
    `© ${author}, ${year}`,
    "",
  ].join("\n");
}

export function writeComplianceArtifacts({ writeRootDocs = false } = {}) {
  const manifest = collectOpenSourceNotices();
  const jsonPath = path.join(rootDir, "shared", "third-party-notices.json");
  fs.writeFileSync(jsonPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  if (writeRootDocs) {
    const productJson = JSON.parse(
      fs.readFileSync(path.join(rootDir, "product.json"), "utf8"),
    );
    fs.writeFileSync(
      path.join(rootDir, "THIRD-PARTY-NOTICES.md"),
      renderThirdPartyNoticesMarkdown(manifest),
      "utf8",
    );
    fs.writeFileSync(
      path.join(rootDir, "PRIVACY.md"),
      renderDefaultPrivacyMarkdown(productJson),
      "utf8",
    );
  }
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const writeRootDocs = process.argv.includes("--write-docs");
  const manifest = writeComplianceArtifacts({ writeRootDocs });
  console.log(
    `[notices] Generated ${manifest.items.length} open-source notice(s) -> shared/third-party-notices.json${writeRootDocs ? " + PRIVACY.md + THIRD-PARTY-NOTICES.md" : ""}`,
  );
}

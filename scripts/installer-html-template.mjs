import { resolveProductLogoAsset } from "./product-config.mjs";

function escapeHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toInlineHtml5Svg(svgMarkup) {
  // HTML5 inline <svg> natively uses SVG namespace; strip http(s) XML namespace URIs so
  // the generated bundle remains 100% free of any http:// or https:// literal strings.
  let cleaned = svgMarkup
    .replace(/\s+xmlns(?::[A-Za-z0-9_-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
    .trim();
  cleaned = cleaned.replace(/^<svg\b/i, '<svg class="brand-logo-svg" aria-hidden="true"');
  return cleaned;
}

function renderBrandLogoSlot(logoAsset) {
  if (logoAsset.kind === "svg" && logoAsset.inlineMarkup) {
    return toInlineHtml5Svg(logoAsset.inlineMarkup);
  }
  return `<img class="brand-logo-img" src="${logoAsset.dataUrl}" width="48" height="48" alt="" draggable="false" />`;
}

/**
 * 构建 100% 离线自包含的 Fluent 2 深浅色自适应安装器 / 卸载器 HTML。
 * @param {{
 *   mode: "install" | "uninstall";
 *   product: import("../shared/product").ProductConfig;
 *   rootDir: string;
 * }} opts
 */
export function renderInstallerHtml({ mode, product, rootDir }) {
  const isUninstall = mode === "uninstall";
  const logoAsset = resolveProductLogoAsset(rootDir, product);
  const brandLogoHtml = renderBrandLogoSlot(logoAsset);
  const productNameHtml = escapeHtml(product.productName);
  const versionHtml = escapeHtml(product.version);
  const dataFolderHtml = escapeHtml(product.dataFolderName);

  const stepLabels = isUninstall
    ? ["卸载选项", "移除文件", "卸载完成"]
    : ["范围与目录", "写入文件", "安装完成"];

  const accentLight = isUninstall ? "#c42b1c" : "#0f6cbd";
  const accentHoverLight = isUninstall ? "#a82315" : "#115ea3";
  const accentDark = isUninstall ? "#d83b2c" : "#2886de";
  const accentHoverDark = isUninstall ? "#e44c3d" : "#3a94e8";
  const railBgLight = isUninstall ? "#faf5f5" : "#f3f6fb";
  const railBorderLight = isUninstall ? "#efe2e2" : "#e4eaf3";
  const railBgDark = isUninstall ? "#241d1f" : "#181b20";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${productNameHtml}</title>
  <style>
    :root {
      color-scheme: light dark;
      --win-bg: #ffffff;
      --rail-bg: ${railBgLight};
      --rail-border: ${railBorderLight};
      --fg: #0f172a;
      --fg-muted: #64748b;
      --fg-subtle: #94a3b8;
      --card-bg: #ffffff;
      --card-hover: #f8fafc;
      --card-border: #d8e0ea;
      --active-bg: #f0f6ff;
      --active-border: #0f6cbd;
      --active-fg: #0b4f8c;
      --input-bg: #f8fafc;
      --input-border: #cbd5e1;
      --input-focus: #0f6cbd;
      --accent: ${accentLight};
      --accent-hover: ${accentHoverLight};
      --primary-blue: #0f6cbd;
      --primary-blue-hover: #115ea3;
      --danger: #c42b1c;
      --switch-off-bg: #ffffff;
      --switch-off-border: #8a94a6;
      --switch-off-thumb: #525e70;
      --divider: #e8edf4;
      --win-btn-hover: rgba(15, 23, 42, 0.06);
    }

    @media (prefers-color-scheme: dark) {
      :root {
        --win-bg: #1f2228;
        --rail-bg: ${railBgDark};
        --rail-border: rgba(255, 255, 255, 0.07);
        --fg: #f1f5f9;
        --fg-muted: #94a3b8;
        --fg-subtle: #64748b;
        --card-bg: #262a31;
        --card-hover: #2c313a;
        --card-border: rgba(255, 255, 255, 0.12);
        --active-bg: rgba(56, 152, 255, 0.14);
        --active-border: #479ef5;
        --active-fg: #96caff;
        --input-bg: #17191e;
        --input-border: rgba(255, 255, 255, 0.15);
        --input-focus: #479ef5;
        --accent: ${accentDark};
        --accent-hover: ${accentHoverDark};
        --primary-blue: #2886de;
        --primary-blue-hover: #3a94e8;
        --danger: #e04333;
        --switch-off-bg: transparent;
        --switch-off-border: #8a94a6;
        --switch-off-thumb: #cbd5e1;
        --divider: rgba(255, 255, 255, 0.09);
        --win-btn-hover: rgba(255, 255, 255, 0.08);
      }
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      user-select: none;
      -webkit-user-select: none;
    }

    html, body {
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--win-bg);
      color: var(--fg);
      font-family: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
      font-size: 12px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }

    .tabular {
      font-variant-numeric: tabular-nums;
    }

    .shell {
      width: 100vw;
      height: 100vh;
      display: grid;
      grid-template-columns: 192px 1fr;
      background: var(--win-bg);
    }

    /* Full-height frameless left brand rail */
    .rail {
      background: var(--rail-bg);
      border-right: 1px solid var(--rail-border);
      padding: 22px 20px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }

    .brand-group {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .brand-logo-wrap {
      width: 48px;
      height: 48px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.14));
    }

    .brand-logo-svg,
    .brand-logo-img {
      width: 48px;
      height: 48px;
      display: block;
    }

    .brand-title {
      font-size: 16px;
      font-weight: 600;
      line-height: 1.3;
      letter-spacing: -0.01em;
      color: var(--fg);
    }

    .brand-version {
      margin-top: 3px;
      font-size: 12px;
      line-height: 1.2;
      color: var(--fg-muted);
    }

    .timeline {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .step-row {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .step-dot {
      width: 20px;
      height: 20px;
      border-radius: 9999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
      line-height: 1;
      border: 1.5px solid var(--card-border);
      color: var(--fg-subtle);
      background: transparent;
      flex-shrink: 0;
      transition: background-color 150ms cubic-bezier(0.2, 0, 0, 1), border-color 150ms cubic-bezier(0.2, 0, 0, 1), color 150ms cubic-bezier(0.2, 0, 0, 1);
    }

    .step-label {
      font-size: 12px;
      line-height: 1.2;
      color: var(--fg-subtle);
      transition: color 150ms cubic-bezier(0.2, 0, 0, 1);
    }

    .step-row.is-active .step-dot {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
      font-weight: 600;
    }

    .step-row.is-active .step-label {
      color: var(--fg);
      font-weight: 600;
    }

    .step-row.is-done .step-dot {
      background: transparent;
      border-color: var(--accent);
      color: var(--accent);
      font-weight: 600;
    }

    .step-row.is-done .step-label {
      color: var(--fg-muted);
    }

    .step-line {
      margin-left: 9px;
      width: 1.5px;
      height: 11px;
      background: var(--card-border);
    }

    /* Right content pane */
    .main-pane {
      display: flex;
      flex-direction: column;
      padding: 10px 22px 20px 22px;
      min-width: 0;
      height: 100vh;
    }

    .titlebar-strip {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      height: 26px;
      margin-right: -10px;
      flex-shrink: 0;
      gap: 2px;
    }

    .win-ctl {
      width: 30px;
      height: 24px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--fg-muted);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), color 140ms cubic-bezier(0.2, 0, 0, 1);
    }

    .win-ctl:hover {
      background: var(--win-btn-hover);
      color: var(--fg);
    }

    .win-ctl.is-close:hover {
      background: #c42b1c;
      color: #ffffff;
    }

    .win-ctl:disabled {
      opacity: 0.32;
      pointer-events: none;
    }

    .view-stage {
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      min-height: 0;
      padding-top: 2px;
    }

    .hidden {
      display: none !important;
    }

    .page-title {
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.01em;
      line-height: 1.3;
      color: var(--fg);
    }

    .form-stack {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .field-group {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .field-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      color: var(--fg-muted);
    }

    .field-header-stats {
      display: inline-flex;
      align-items: center;
      gap: 12px;
    }

    .scope-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }

    .scope-card {
      text-align: left;
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--card-bg);
      border: 1.5px solid var(--card-border);
      color: var(--fg);
      cursor: pointer;
      font-family: inherit;
      transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1);
    }

    .scope-card:hover {
      background: var(--card-hover);
    }

    .scope-card.is-selected {
      background: var(--active-bg);
      border-color: var(--active-border);
    }

    .scope-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.25;
      color: var(--fg);
    }

    .scope-card.is-selected .scope-card-head {
      color: var(--active-fg);
    }

    .scope-card-sub {
      margin-top: 4px;
      font-size: 11.5px;
      line-height: 1.3;
      color: var(--fg-muted);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .dir-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .dir-input {
      flex: 1;
      min-width: 0;
      height: 32px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--input-border);
      background: var(--input-bg);
      color: var(--fg);
      font-family: inherit;
      font-size: 12px;
      outline: none;
      user-select: text;
      -webkit-user-select: text;
      transition: border-color 140ms cubic-bezier(0.2, 0, 0, 1);
    }

    .dir-input:focus {
      border-color: var(--input-focus);
    }

    .summary-box {
      padding: 11px 13px;
      border-radius: 8px;
      background: var(--input-bg);
      border: 1px solid var(--divider);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .summary-caption {
      font-size: 11.5px;
      color: var(--fg-muted);
    }

    .summary-path {
      font-size: 12px;
      font-weight: 500;
      color: var(--fg);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Flat borderless Switch row (zero fake input box!) */
    .switch-row {
      padding-top: 3px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
    }

    .switch-copy {
      min-width: 0;
      flex: 1;
    }

    .switch-title {
      font-size: 12px;
      font-weight: 500;
      color: var(--fg);
      line-height: 1.3;
    }

    .switch-desc {
      margin-top: 2px;
      font-size: 11.5px;
      color: var(--fg-muted);
      line-height: 1.35;
    }

    .space-error {
      color: var(--danger);
      font-weight: 600;
    }

    .fluent-switch {
      width: 40px;
      height: 20px;
      border-radius: 9999px;
      background: var(--switch-off-bg);
      border: 1.5px solid var(--switch-off-border);
      cursor: pointer;
      flex-shrink: 0;
      padding: 0 3px;
      display: inline-flex;
      align-items: center;
      justify-content: flex-start;
      transition: background-color 150ms cubic-bezier(0.2, 0, 0, 1), border-color 150ms cubic-bezier(0.2, 0, 0, 1);
    }

    .fluent-switch-thumb {
      width: 12px;
      height: 12px;
      border-radius: 9999px;
      background: var(--switch-off-thumb);
      display: block;
      transition: transform 150ms cubic-bezier(0.2, 0, 0, 1), background-color 150ms cubic-bezier(0.2, 0, 0, 1);
    }

    .fluent-switch[aria-checked="true"] {
      background: var(--accent);
      border-color: var(--accent);
    }

    .fluent-switch[aria-checked="true"] .fluent-switch-thumb {
      transform: translateX(19px);
      background: #ffffff;
    }

    .footer-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      padding-top: 10px;
      flex-shrink: 0;
    }

    .btn {
      height: 32px;
      padding: 0 16px;
      border-radius: 7px;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background-color 140ms cubic-bezier(0.2, 0, 0, 1), border-color 140ms cubic-bezier(0.2, 0, 0, 1), opacity 140ms cubic-bezier(0.2, 0, 0, 1);
    }

    .btn-secondary {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      color: var(--fg);
    }

    .btn-secondary:hover {
      background: var(--card-hover);
    }

    .btn-browse {
      padding: 0 13px;
      flex-shrink: 0;
    }

    .btn-primary {
      padding: 0 20px;
      border: 1px solid transparent;
      background: var(--accent);
      color: #ffffff;
    }

    .btn-primary:hover {
      background: var(--accent-hover);
    }

    .btn:disabled {
      opacity: 0.45;
      pointer-events: none;
    }

    /* Step 2 Progress & Step 3 Finish */
    .center-stage {
      margin: auto 0;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .stage-sub {
      margin-top: 4px;
      font-size: 12px;
      color: var(--fg-muted);
      line-height: 1.5;
    }

    .progress-track {
      width: 100%;
      height: 6px;
      border-radius: 9999px;
      background: var(--divider);
      overflow: hidden;
    }

    .progress-fill {
      height: 100%;
      width: 4%;
      border-radius: 9999px;
      background: var(--accent);
      transition: width 160ms cubic-bezier(0.2, 0, 0, 1);
    }

    .progress-meta {
      margin-top: 6px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11.5px;
      color: var(--fg-muted);
    }

    .done-badge {
      width: 36px;
      height: 36px;
      border-radius: 9999px;
      background: var(--accent);
      color: #ffffff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
      font-weight: 700;
    }

    .path-inline {
      color: var(--fg);
      font-weight: 500;
      word-break: break-all;
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition: none !important;
        animation: none !important;
      }
    }
  </style>
</head>
<body>
  <div class="shell">
    <aside class="rail" data-drag-region="true">
      <div class="brand-group" data-drag-region="true">
        <div class="brand-logo-wrap" data-drag-region="true">
          ${brandLogoHtml}
        </div>
        <div data-drag-region="true">
          <div class="brand-title">${productNameHtml}</div>
          <div class="brand-version tabular">${versionHtml}</div>
        </div>
      </div>

      <div class="timeline" data-drag-region="true">
        <div class="step-row is-active" id="step-node-1">
          <span class="step-dot tabular" id="step-dot-1">1</span>
          <span class="step-label">${stepLabels[0]}</span>
        </div>
        <div class="step-line"></div>
        <div class="step-row" id="step-node-2">
          <span class="step-dot tabular" id="step-dot-2">2</span>
          <span class="step-label">${stepLabels[1]}</span>
        </div>
        <div class="step-line"></div>
        <div class="step-row" id="step-node-3">
          <span class="step-dot tabular" id="step-dot-3">3</span>
          <span class="step-label">${stepLabels[2]}</span>
        </div>
      </div>
    </aside>

    <main class="main-pane">
      <header class="titlebar-strip" data-drag-region="true">
        <button type="button" class="win-ctl" id="btn-win-min" title="最小化" aria-label="最小化">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M1.5 5h7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          </svg>
        </button>
        <button type="button" class="win-ctl is-close" id="btn-win-close" title="关闭" aria-label="关闭">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="M2 2l6 6M8 2L2 8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
          </svg>
        </button>
      </header>

      <!-- Step 1 -->
      <section class="view-stage" id="stage-step-1">
        ${
          !isUninstall
            ? `<div class="form-stack">
          <h1 class="page-title">安装设置</h1>

          <div class="field-group">
            <div class="field-header">
              <span>安装范围</span>
            </div>
            <div class="scope-grid">
              <button type="button" class="scope-card is-selected" id="card-scope-all">
                <div class="scope-card-head">
                  <span>为所有用户安装</span>
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M8 1.5L2.5 3.8v4.1c0 3.4 2.3 6.3 5.5 7.1 3.2-.8 5.5-3.7 5.5-7.1V3.8L8 1.5z" stroke="currentColor" stroke-width="1.4"/>
                  </svg>
                </div>
                <div class="scope-card-sub"><span>公用程序目录</span><span>需管理员权限</span></div>
              </button>

              <button type="button" class="scope-card" id="card-scope-user">
                <div class="scope-card-head">
                  <span>仅为当前账户安装</span>
                </div>
                <div class="scope-card-sub"><span>个人账户目录</span><span>免提权</span></div>
              </button>
            </div>
          </div>

          <div class="field-group">
            <div class="field-header">
              <span>目标文件夹</span>
              <span class="field-header-stats tabular" id="space-readout"><span>所需 -- MB</span><span>可用 -- GB</span></span>
            </div>
            <div class="dir-row">
              <input type="text" class="dir-input" id="dir-input" spellcheck="false" autocomplete="off" />
              <button type="button" class="btn btn-secondary btn-browse" id="btn-browse">浏览…</button>
            </div>
          </div>

          <div class="switch-row">
            <div class="switch-copy">
              <div class="switch-title">创建桌面快捷方式</div>
              <div class="switch-desc" id="shortcut-hint">安装完成后在桌面生成启动图标</div>
            </div>
            <button type="button" role="switch" aria-checked="true" aria-label="创建桌面快捷方式" class="fluent-switch" id="sw-toggle">
              <span class="fluent-switch-thumb"></span>
            </button>
          </div>
        </div>

        <div class="footer-actions">
          <button type="button" class="btn btn-secondary" id="btn-cancel">取消</button>
          <button type="button" class="btn btn-primary" id="btn-start">开始安装</button>
        </div>`
            : `<div class="form-stack">
          <h1 class="page-title">卸载 ${productNameHtml}</h1>

          <div class="field-group hidden" id="un-dual-scope-wrap">
            <div class="field-header">
              <span>检测到两个安装范围，请选择要卸载的版本</span>
            </div>
            <div class="scope-grid">
              <button type="button" class="scope-card is-selected" id="card-scope-all">
                <div class="scope-card-head">
                  <span>所有用户版本</span>
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M8 1.5L2.5 3.8v4.1c0 3.4 2.3 6.3 5.5 7.1 3.2-.8 5.5-3.7 5.5-7.1V3.8L8 1.5z" stroke="currentColor" stroke-width="1.4"/>
                  </svg>
                </div>
                <div class="scope-card-sub">公用程序目录</div>
              </button>
              <button type="button" class="scope-card" id="card-scope-user">
                <div class="scope-card-head">
                  <span>当前账户版本</span>
                </div>
                <div class="scope-card-sub">个人账户目录</div>
              </button>
            </div>
          </div>

          <div class="summary-box">
            <div class="summary-caption">即将从以下位置移除程序本体与快捷方式</div>
            <div class="summary-path" id="un-target-path">--</div>
          </div>

          <div class="switch-row">
            <div class="switch-copy">
              <div class="switch-title">同时清理应用本地配置与检索索引</div>
              <div class="switch-desc">删除 %APPDATA%\\${dataFolderHtml} 缓存，绝不触碰任何原始 AI 会话文件</div>
            </div>
            <button type="button" role="switch" aria-checked="false" aria-label="同时清理应用本地配置与检索索引" class="fluent-switch" id="sw-toggle">
              <span class="fluent-switch-thumb"></span>
            </button>
          </div>
        </div>

        <div class="footer-actions">
          <button type="button" class="btn btn-secondary" id="btn-cancel">取消</button>
          <button type="button" class="btn btn-primary" id="btn-start">开始卸载</button>
        </div>`
        }
      </section>

      <!-- Step 2 -->
      <section class="view-stage hidden" id="stage-step-2">
        <div class="center-stage">
          <div>
            <h1 class="page-title">${isUninstall ? `正在卸载 ${productNameHtml}` : `正在安装 ${productNameHtml}`}</h1>
            <p class="stage-sub" id="progress-status">${
              isUninstall
                ? "正在停止后台桥接进程并移除程序目录…"
                : "正在关闭旧版驻留桥接进程并写入程序文件…"
            }</p>
          </div>
          <div>
            <div class="progress-track">
              <div class="progress-fill" id="progress-fill"></div>
            </div>
            <div class="progress-meta tabular">
              <span id="progress-caption">${isUninstall ? "正在清理程序文件" : "正在写入程序文件"}</span>
              <span id="progress-pct">0%</span>
            </div>
          </div>
        </div>
        <div class="footer-actions"></div>
      </section>

      <!-- Step 3 -->
      <section class="view-stage hidden" id="stage-step-3">
        ${
          !isUninstall
            ? `<div class="center-stage">
          <div class="done-badge" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M4 9.3l3.3 3.3L14 5.8" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>
          <div>
            <h1 class="page-title">${productNameHtml} 已安装就绪</h1>
            <p class="stage-sub">
              程序已写入 <span class="path-inline" id="final-dir"></span>。原有本地会话归档、星标批注与外部助手连接配置均已无损保留。
            </p>
          </div>
        </div>
        <div class="footer-actions">
          <button type="button" class="btn btn-secondary" id="btn-finish-close">完成</button>
          <button type="button" class="btn btn-primary" id="btn-finish-run">立即打开</button>
        </div>`
            : `<div class="center-stage">
          <div>
            <h1 class="page-title">${productNameHtml} 已完成卸载</h1>
            <p class="stage-sub" id="un-finish-copy">
              程序文件已从电脑移除；应用本地收藏批注配置与原始 AI 会话记录均已完好保留。
            </p>
          </div>
        </div>
        <div class="footer-actions">
          <button type="button" class="btn btn-secondary" id="btn-finish-close">完成</button>
        </div>`
        }
      </section>
    </main>
  </div>

  <script>
    (function () {
      const IS_UNINSTALL = ${isUninstall ? "true" : "false"};
      const state = {
        step: 1,
        scope: "all",
        instDir: "",
        defaultMachineDir: "",
        defaultUserDir: "",
        userEditedDir: false,
        toggleChecked: !IS_UNINSTALL,
        hasPerMachine: false,
        hasPerUser: false,
        requiredBytes: 288 * 1024 * 1024,
        freeBytes: -1,
        dirValid: true,
        percent: 0
      };

      function postHost(payload) {
        if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
          window.chrome.webview.postMessage(JSON.stringify(payload));
        }
      }

      document.addEventListener("contextmenu", function (e) { e.preventDefault(); });
      document.addEventListener("keydown", function (e) {
        if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && (e.key === "r" || e.key === "R"))) {
          e.preventDefault();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          if (state.step === 1) postHost({ type: "cancel" });
          else if (state.step === 3) postHost({ type: "finishClose" });
        }
      });

      document.addEventListener("mousedown", function (e) {
        if (e.button !== 0) return;
        const target = e.target;
        if (!target || typeof target.closest !== "function") return;
        if (target.closest("button, input, a, select, textarea")) return;
        if (target.closest("[data-drag-region='true']")) {
          postHost({ type: "dragWindow" });
        }
      });

      function formatBytes(bytes) {
        if (!(bytes >= 0)) return "--";
        const gb = bytes / (1024 * 1024 * 1024);
        if (gb >= 1) return gb.toFixed(1) + " GB";
        const mb = Math.max(1, Math.round(bytes / (1024 * 1024)));
        return mb + " MB";
      }

      const CHECK_ICON_SVG = '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 6.3l2.3 2.3L9.6 3.7" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg>';

      function updateTimeline() {
        for (let i = 1; i <= 3; i++) {
          const row = document.getElementById("step-node-" + i);
          const dot = document.getElementById("step-dot-" + i);
          if (!row || !dot) continue;
          row.classList.remove("is-active", "is-done");
          if (i < state.step) {
            row.classList.add("is-done");
            dot.innerHTML = CHECK_ICON_SVG;
          } else if (i === state.step) {
            row.classList.add("is-active");
            dot.textContent = String(i);
          } else {
            dot.textContent = String(i);
          }
        }
        for (let i = 1; i <= 3; i++) {
          const stage = document.getElementById("stage-step-" + i);
          if (stage) stage.classList.toggle("hidden", i !== state.step);
        }
        const closeBtn = document.getElementById("btn-win-close");
        if (closeBtn) {
          closeBtn.disabled = state.step === 2;
        }
      }

      function updateScopeCards() {
        const cardAll = document.getElementById("card-scope-all");
        const cardUser = document.getElementById("card-scope-user");
        if (cardAll) cardAll.classList.toggle("is-selected", state.scope === "all");
        if (cardUser) cardUser.classList.toggle("is-selected", state.scope === "user");

        if (!IS_UNINSTALL) {
          const hint = document.getElementById("shortcut-hint");
          const isUpgrade =
            (state.scope === "all" && state.hasPerMachine) ||
            (state.scope === "user" && state.hasPerUser);
          if (hint) {
            hint.textContent = isUpgrade
              ? "检测到已安装版本，将无损保留全部个人配置覆盖升级"
              : "安装完成后在桌面生成启动图标";
          }
        } else {
          const dualWrap = document.getElementById("un-dual-scope-wrap");
          if (dualWrap) {
            dualWrap.classList.toggle("hidden", !(state.hasPerMachine && state.hasPerUser));
          }
          const pathEl = document.getElementById("un-target-path");
          if (pathEl) {
            pathEl.textContent = state.instDir || "--";
          }
        }
      }

      function updateSwitchUI() {
        const sw = document.getElementById("sw-toggle");
        if (sw) {
          sw.setAttribute("aria-checked", state.toggleChecked ? "true" : "false");
        }
      }

      function updateSpaceUI() {
        if (IS_UNINSTALL) return;
        const el = document.getElementById("space-readout");
        const startBtn = document.getElementById("btn-start");
        const reqMb = Math.max(1, Math.round(state.requiredBytes / (1024 * 1024)));
        if (!state.dirValid || !state.instDir.trim()) {
          if (el) {
            el.textContent = "目标路径无效，请选择有效磁盘目录";
            el.classList.add("space-error");
          }
          if (startBtn) startBtn.disabled = true;
          return;
        }
        const enough = state.freeBytes < 0 || state.freeBytes >= state.requiredBytes;
        if (el) {
          el.textContent = "";
          if (!enough) {
            el.textContent = "磁盘空间不足（所需 " + reqMb + " MB，可用 " + formatBytes(state.freeBytes) + "）";
            el.classList.add("space-error");
          } else {
            const s1 = document.createElement("span");
            s1.textContent = "所需 " + reqMb + " MB";
            const s2 = document.createElement("span");
            s2.textContent = "可用 " + formatBytes(state.freeBytes);
            el.appendChild(s1);
            el.appendChild(s2);
            el.classList.remove("space-error");
          }
        }
        if (startBtn) startBtn.disabled = !enough;
      }

      function updateProgressUI(pct) {
        const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
        state.percent = clamped;
        const fill = document.getElementById("progress-fill");
        const pctEl = document.getElementById("progress-pct");
        if (fill) fill.style.width = Math.max(4, clamped) + "%";
        if (pctEl) pctEl.textContent = clamped + "%";
      }

      function updateFinishUI() {
        if (!IS_UNINSTALL) {
          const dirEl = document.getElementById("final-dir");
          if (dirEl) dirEl.textContent = state.instDir;
        } else {
          const copyEl = document.getElementById("un-finish-copy");
          if (copyEl) {
            copyEl.textContent = state.toggleChecked
              ? "程序文件与应用本地配置缓存已一并清理完毕；你电脑上的所有原始 AI 会话记录均完好保留。"
              : "程序文件已从电脑移除；应用本地收藏批注配置与原始 AI 会话记录均已完好保留。";
          }
        }
      }

      function selectScope(nextScope) {
        if (state.scope === nextScope) return;
        state.scope = nextScope;
        if (!state.userEditedDir) {
          const nextDefault = nextScope === "all" ? state.defaultMachineDir : state.defaultUserDir;
          if (nextDefault) {
            state.instDir = nextDefault;
            const input = document.getElementById("dir-input");
            if (input) input.value = nextDefault;
            postHost({ type: "checkDir", instDir: nextDefault });
          }
        }
        updateScopeCards();
      }

      const btnMin = document.getElementById("btn-win-min");
      if (btnMin) btnMin.addEventListener("click", function () { postHost({ type: "minimize" }); });

      const btnClose = document.getElementById("btn-win-close");
      if (btnClose) btnClose.addEventListener("click", function () {
        if (state.step === 3) postHost({ type: "finishClose" });
        else if (state.step === 1) postHost({ type: "cancel" });
      });

      const btnCancel = document.getElementById("btn-cancel");
      if (btnCancel) btnCancel.addEventListener("click", function () { postHost({ type: "cancel" }); });

      const cardAll = document.getElementById("card-scope-all");
      if (cardAll) cardAll.addEventListener("click", function () { selectScope("all"); });

      const cardUser = document.getElementById("card-scope-user");
      if (cardUser) cardUser.addEventListener("click", function () { selectScope("user"); });

      const swToggle = document.getElementById("sw-toggle");
      if (swToggle) swToggle.addEventListener("click", function () {
        state.toggleChecked = !state.toggleChecked;
        updateSwitchUI();
      });

      let dirTimer = 0;
      const dirInput = document.getElementById("dir-input");
      if (dirInput) {
        dirInput.addEventListener("input", function () {
          state.userEditedDir = true;
          state.instDir = dirInput.value;
          clearTimeout(dirTimer);
          dirTimer = setTimeout(function () {
            postHost({ type: "checkDir", instDir: state.instDir });
          }, 120);
        });
      }

      const btnBrowse = document.getElementById("btn-browse");
      if (btnBrowse) btnBrowse.addEventListener("click", function () {
        postHost({ type: "browseDir", instDir: state.instDir });
      });

      const btnStart = document.getElementById("btn-start");
      if (btnStart) btnStart.addEventListener("click", function () {
        postHost({
          type: "start",
          scope: state.scope,
          instDir: state.instDir.trim(),
          toggle: state.toggleChecked ? "1" : "0"
        });
      });

      const btnFinishClose = document.getElementById("btn-finish-close");
      if (btnFinishClose) btnFinishClose.addEventListener("click", function () {
        postHost({ type: "finishClose" });
      });

      const btnFinishRun = document.getElementById("btn-finish-run");
      if (btnFinishRun) btnFinishRun.addEventListener("click", function () {
        postHost({ type: "finishRun" });
      });

      function applyHostMessage(msg) {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "init") {
          state.scope = msg.scope === "user" ? "user" : "all";
          state.defaultMachineDir = msg.defaultMachineDir || msg.instDir || "";
          state.defaultUserDir = msg.defaultUserDir || msg.instDir || "";
          state.instDir = msg.instDir || (state.scope === "all" ? state.defaultMachineDir : state.defaultUserDir);
          state.hasPerMachine = Boolean(msg.hasPerMachine);
          state.hasPerUser = Boolean(msg.hasPerUser);
          if (typeof msg.toggle === "boolean") state.toggleChecked = msg.toggle;
          if (typeof msg.requiredBytes === "number" && msg.requiredBytes > 0) {
            state.requiredBytes = msg.requiredBytes;
          }
          if (typeof msg.freeBytes === "number") state.freeBytes = msg.freeBytes;
          if (typeof msg.dirValid === "boolean") state.dirValid = msg.dirValid;
          if (dirInput) dirInput.value = state.instDir;
          updateScopeCards();
          updateSwitchUI();
          updateSpaceUI();
          if (typeof msg.initialStep === "number" && msg.initialStep >= 1 && msg.initialStep <= 3) {
            state.step = msg.initialStep;
            if (state.step === 2) updateProgressUI(msg.percent || 4);
            if (state.step === 3) updateFinishUI();
            updateTimeline();
          }
        } else if (msg.type === "dirChecked") {
          if (typeof msg.instDir === "string" && msg.fromBrowse) {
            state.userEditedDir = true;
            state.instDir = msg.instDir;
            if (dirInput) dirInput.value = msg.instDir;
          }
          if (typeof msg.freeBytes === "number") state.freeBytes = msg.freeBytes;
          if (typeof msg.dirValid === "boolean") state.dirValid = msg.dirValid;
          updateSpaceUI();
        } else if (msg.type === "setStep") {
          state.step = msg.step;
          if (typeof msg.instDir === "string" && msg.instDir) state.instDir = msg.instDir;
          if (typeof msg.toggle === "boolean") state.toggleChecked = msg.toggle;
          if (typeof msg.percent === "number") updateProgressUI(msg.percent);
          if (state.step === 3) updateFinishUI();
          updateTimeline();
        } else if (msg.type === "progress") {
          updateProgressUI(msg.percent);
        }
      }

      window.__roamerApplyHostMsg = applyHostMessage;

      if (window.chrome && window.chrome.webview) {
        window.chrome.webview.addEventListener("message", function (event) {
          let payload = event.data;
          if (typeof payload === "string") {
            try { payload = JSON.parse(payload); } catch (_e) { return; }
          }
          applyHostMessage(payload);
        });
      }

      // Support query params for standalone visual inspection (?step=1|2|3&instDir=...)
      try {
        const params = new URLSearchParams(window.location.search);
        if (params.has("preview")) {
          applyHostMessage({
            type: "init",
            scope: params.get("scope") || "all",
            instDir: params.get("instDir") || "C:\\\\Program Files\\\\${escapeHtml(product.packageName)}",
            defaultMachineDir: "C:\\\\Program Files\\\\${escapeHtml(product.packageName)}",
            defaultUserDir: "C:\\\\Users\\\\User\\\\AppData\\\\Local\\\\Programs\\\\${escapeHtml(product.packageName)}",
            hasPerMachine: params.get("upgrade") !== "0",
            hasPerUser: params.get("dual") === "1",
            toggle: params.has("toggle") ? params.get("toggle") === "1" : !IS_UNINSTALL,
            requiredBytes: 288 * 1024 * 1024,
            freeBytes: 485.2 * 1024 * 1024 * 1024,
            dirValid: true,
            initialStep: Number(params.get("step") || "1"),
            percent: Number(params.get("pct") || "68")
          });
        }
      } catch (_err) {}

      postHost({ type: "ready" });
    })();
  </script>
</body>
</html>
`;
}

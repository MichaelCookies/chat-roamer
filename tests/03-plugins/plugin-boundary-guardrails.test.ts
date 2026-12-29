import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { validatePluginManifest } from "../../core/plugin-manifest";
import { startArchiveServerAsync } from "../../server/index";
import type { ConversationDetail } from "../../shared/types";

const ROOT = process.cwd();

const HOST_DIRS = ["core", "server", "shared", "src", "desktop", "cli"] as const;
const FORBIDDEN_HOST_PATHS = [
  "shared/providers",
  "shared/plugin-parsers.ts",
  "server/providers/builtin.ts",
  "server/services/context-mailbox.ts",
  "server/mcp-codex.ts",
  "server/providers/index-refresh.ts",
] as const;

const BANNED_VENDOR_LITERALS_RE =
  /["'`](?:antigravity|codex|claude|aistudio|agy_stdout|codex_jsonl|claude_stream_json|antigravity_hooks|claude_hooks|codex_notify)["'`]/;
const BANNED_VENDOR_CSS_CLASS_RE =
  /\.(?:reader-)?(?:antigravity|codex|claude|aistudio)-[a-z0-9_-]+/i;
const BANNED_ROOT_PLUGIN_IMPORT_RE =
  /(?:from|import)\s*\(?["'`](?:\.\.\/)+plugins\/[^"'`]+["'`]/;

export interface HostSourceSnapshot {
  relPath: string;
  content: string;
}

export function verifyHostPluginBoundary(files: HostSourceSnapshot[]): void {
  const violations: string[] = [];
  for (const file of files) {
    const norm = file.relPath.replace(/\\/g, "/");
    for (const bannedPath of FORBIDDEN_HOST_PATHS) {
      if (norm === bannedPath || norm.startsWith(`${bannedPath}/`)) {
        violations.push(`${norm}: 禁止在宿主层保留客户端专属解析目录或兼容入口 (${bannedPath})`);
      }
    }
    const isCss = norm.endsWith(".css");
    const effectiveText = isCss
      ? file.content.replace(/\/\*[\s\S]*?\*\//g, "")
      : file.content;
    const lines = effectiveText.split(/\r?\n/);
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
      if (/\b(?:builtinHost|BUILTIN_SOURCE_PLUGINS)\b/.test(line)) {
        violations.push(`${norm}:${idx + 1}: 业务不得回退到全局预装插件清单`);
      }
      if (BANNED_VENDOR_LITERALS_RE.test(line)) {
        violations.push(`${norm}:${idx + 1}: 宿主层出现特定客户端 ID 或旧版方言枚举字面量 -> ${trimmed}`);
      }
      if (isCss && BANNED_VENDOR_CSS_CLASS_RE.test(line)) {
        violations.push(`${norm}:${idx + 1}: 宿主样式表禁止定义特定厂商前缀类名 -> ${trimmed}`);
      }
      if (BANNED_ROOT_PLUGIN_IMPORT_RE.test(line)) {
        violations.push(`${norm}:${idx + 1}: 宿主层禁止反向导入 plugins/ 源码 -> ${trimmed}`);
      }
    });
  }
  if (violations.length > 0) {
    throw new Error(`宿主 ↔ 插件分治边界门禁未通过：\n${violations.join("\n")}`);
  }
}

function collectHostFiles(rootDir: string): HostSourceSnapshot[] {
  const out: HostSourceSnapshot[] = [];
  for (const rel of FORBIDDEN_HOST_PATHS) {
    const full = path.join(rootDir, rel);
    if (fs.existsSync(full)) {
      out.push({ relPath: rel, content: "" });
    }
  }
  const walk = (dirRel: string) => {
    const abs = path.join(rootDir, dirRel);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(childRel);
      } else if (/\.(?:ts|vue|mjs|cjs|css)$/.test(entry.name)) {
        out.push({
          relPath: childRel,
          content: fs.readFileSync(path.join(rootDir, childRel), "utf8"),
        });
      }
    }
  };
  for (const hostDir of HOST_DIRS) {
    walk(hostDir);
  }
  return out;
}

test("宿主 ↔ 插件分治静态门禁：宿主层零厂商字面量、零插件源码反向导入，且负向破坏用例真实拦截", () => {
  // 1. 真实全仓宿主源码扫描必须 100% 通过
  const realFiles = collectHostFiles(ROOT);
  assert.ok(realFiles.length >= 60, "应扫描全部宿主层源码文件");
  verifyHostPluginBoundary(realFiles);

  // 2. 真实负向破坏测试：任意一类越界回退都必须触发门禁抛错
  const negativeCases: Array<{ label: string; snapshot: HostSourceSnapshot }> = [
    {
      label: "漏传宿主后回退到发行版插件清单",
      snapshot: { relPath: "core/runner.ts", content: "const host = opts.host ?? builtinHost;" },
    },
    {
      label: "宿主出现厂商数据源字面量",
      snapshot: { relPath: "server/leak.ts", content: 'if (client === "antigravity") { forceKill(); }\n' },
    },
    {
      label: "内核残留旧版 CLI 方言枚举",
      snapshot: { relPath: "core/cli-leak.ts", content: 'const mode = "agy_stdout";\n' },
    },
    {
      label: "宿主残留旧版 Hook 协议枚举",
      snapshot: { relPath: "server/hook-leak.ts", content: 'if (protocol === "claude_hooks") {}\n' },
    },
    {
      label: "宿主反向导入 plugins/ 源码",
      snapshot: { relPath: "src/stores/leak.ts", content: 'import { parseAiStudioJson } from "../../../plugins/aistudio/parser";\n' },
    },
    {
      label: "shared/providers 目录死灰复燃",
      snapshot: { relPath: "shared/providers/codex-parser.ts", content: "export const x = 1;\n" },
    },
    {
      label: "宿主 CSS 样式表残留厂商专属类名",
      snapshot: { relPath: "src/styles/overview.css", content: ".codex-cwd-line { display: flex; }\n" },
    },
  ];
  for (const neg of negativeCases) {
    assert.throws(
      () => verifyHostPluginBoundary([neg.snapshot]),
      /宿主 ↔ 插件分治边界门禁未通过/,
      `负向破坏用例未触发拦截：${neg.label}`,
    );
  }
});

test("Manifest 契约校验：严格拦截非法 hookBridge 与 clientProcess.reloadPolicy，并打通沙箱 parseImportFile 接口", async () => {
  const baseManifest = {
    schemaVersion: 1,
    id: "custom-client",
    name: "Custom Client",
    title: "Custom Client",
    version: "1.0.0",
    description: "Custom test plugin",
    kind: "source",
    main: "main.js",
    icon: "icon.svg",
    permissions: ["read_sessions", "edit_client_config"],
  };

  // 负向用例 1：拒绝已废弃的 hookProtocol 字段及非法 hookBridge 枚举
  assert.throws(
    () =>
      validatePluginManifest({
        ...baseManifest,
        sourceCapabilities: { hookProtocol: "claude_hooks" },
      }),
    /hookProtocol/,
  );
  assert.throws(
    () =>
      validatePluginManifest({
        ...baseManifest,
        sourceCapabilities: {
          hookBridge: { promptEvent: "unknown_event", responseEnvelope: "hook_context" },
        },
      }),
    /hookBridge\.promptEvent/,
  );
  assert.throws(
    () =>
      validatePluginManifest({
        ...baseManifest,
        sourceCapabilities: {
          hookBridge: { promptEvent: "pre_invocation", responseEnvelope: "raw_eval" },
        },
      }),
    /hookBridge\.responseEnvelope/,
  );

  // 负向用例 2：拒绝越界 startupGraceMs 或非法 readySignal / terminateMode
  for (const badPolicy of [
    { readySignal: "tcp_open" },
    { terminateMode: "kill_all_system" },
    { startupGraceMs: 200 },
    { startupGraceMs: 999_999 },
    { activatingHint: "" },
  ]) {
    assert.throws(
      () =>
        validatePluginManifest({
          ...baseManifest,
          clientProcess: {
            windowsNames: ["CustomClient.exe"],
            reloadPolicy: badPolicy,
          },
        }),
      /reloadPolicy/,
    );
  }

  // 端到端沙箱本地导入接口验证：aistudio 支持 parse-import，不支持导入的插件返回 404
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-parse-import-"));
  const dataDir = path.join(tmp, "data");
  const homeDir = path.join(tmp, "home");
  const clientDistDir = path.join(tmp, "client");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(clientDistDir, { recursive: true });
  fs.writeFileSync(path.join(clientDistDir, "index.html"), "<html></html>", "utf8");

  const srv = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir,
    userHome: homeDir,
    clientDistDir,
    autoSyncClients: false,
  });
  try {
    const sampleRaw = JSON.stringify({
      runSettings: { model: "models/gemini-2.5-pro" },
      chunkedPrompt: {
        chunks: [
          { role: "user", text: "你好，测试沙箱导入" },
          { role: "model", text: "沙箱解析成功！" },
        ],
      },
    });
    const okRes = await fetch(`${srv.url}/api/plugins/aistudio/parse-import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({
        rawText: sampleRaw,
        filename: "Sandbox_Import_Test",
        sizeBytes: Buffer.byteLength(sampleRaw, "utf8"),
        updatedAt: "2026-12-24T02:00:00.000Z",
      }),
    });
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as { detail: ConversationDetail | null };
    assert.ok(okBody.detail);
    assert.equal(okBody.detail?.title, "Sandbox_Import_Test");
    assert.equal(okBody.detail?.messages.length, 2);

    const unsupportedRes = await fetch(`${srv.url}/api/plugins/codex/parse-import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ rawText: "{}" }),
    });
    assert.equal(unsupportedRes.status, 404);
  } finally {
    await srv.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

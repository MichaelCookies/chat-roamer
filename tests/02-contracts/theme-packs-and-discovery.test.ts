import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { buildThemePacksSync } from "../../core/theme-loader";
import {
  compileThemeCss,
  resolveCounterpartThemeId,
  type ThemePackage,
  type StylePackPackage,
} from "../../shared/theme";
import {
  compileDeclarativeThemeJson,
  compileDeclarativeThemePack,
} from "../../shared/theme-schema";
import { startArchiveServerAsync } from "../../server/index";

// 合法 1x1 透明 PNG
const VALID_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildTestZip(
  entries: Array<{ name: string; data: Buffer; deflate?: boolean }>,
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf-8");
    const method = entry.deflate === false ? 0 : 8;
    const compData =
      method === 8 ? zlib.deflateRawSync(entry.data) : Buffer.from(entry.data);
    const sum = crc32(entry.data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(compData.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compData);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0x0800, 8);
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt16LE(0, 12);
    cdHeader.writeUInt16LE(0, 14);
    cdHeader.writeUInt32LE(sum, 16);
    cdHeader.writeUInt32LE(compData.length, 20);
    cdHeader.writeUInt32LE(entry.data.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(localOffset, 42);

    cdParts.push(cdHeader, nameBuf);
    localOffset += localHeader.length + nameBuf.length + compData.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test("declarative theme schema enforces whitelist, security redlines, default colorSystem, and HCT contrast gate", () => {
  const validColorScheme = compileDeclarativeThemeJson({
    schemaVersion: 1,
    kind: "color-scheme",
    id: "custom-cobalt",
    name: "钴蓝",
    targetStyle: "material-you",
    family: "cobalt",
    seed: "#1F4EA8",
  });
  assert.equal(validColorScheme.id, "custom-cobalt");
  assert.equal(validColorScheme.targetStyle, "material-you");
  assert.equal(validColorScheme.family, "cobalt");
  assert.equal(validColorScheme.description, "");

  // Universal color-scheme with targetStyle: "default"
  const universalPack = compileDeclarativeThemePack({
    schemaVersion: 1,
    kind: "color-scheme",
    id: "sakura-universal",
    name: "樱霞通用",
    description: "测试跨风格通用配色",
    targetStyle: "default",
    seed: "#A63D63",
  });
  assert.ok(universalPack.universalScheme);
  assert.equal(universalPack.universalScheme?.targetStyle, "default");

  // Zero-color dynamic style-pack with colorSystem: "default"
  const zeroColorStylePack = compileDeclarativeThemePack({
    schemaVersion: 1,
    kind: "style-pack",
    id: "paper-ink",
    name: "纸墨高对比",
    description: "零配色填色直接继承框架预设色板",
    colorSystem: "default",
    craft: {
      surfaceMaterial: "flat",
      controlChrome: "fluent",
      borderWidth: 1,
      controlRadius: 2,
      searchRadius: 4,
      flyoutRadius: 4,
      backdropBlur: 0,
      cardOpacity: 100,
      progressTrackHeight: 2,
      headerChrome: "seamless",
      turnLayout: "cards",
      settingsLayout: "grouped",
      focusRingStyle: "fluent-dual-ring",
    },
  });
  assert.ok(zeroColorStylePack.stylePack);
  assert.equal(zeroColorStylePack.stylePack?.id, "paper-ink");
  assert.equal(zeroColorStylePack.stylePack?.colorSystem, "default");
  assert.equal(zeroColorStylePack.stylePack.paletteMode, "flat");
  assert.ok(!("surfaceMaterial" in zeroColorStylePack.stylePack.craft));

  // Rejects unknown top-level / CSS fields
  assert.throws(
    () =>
      compileDeclarativeThemeJson({
        schemaVersion: 1,
        kind: "color-scheme",
        id: "evil-css",
        name: "Evil",
        description: "desc",
        targetStyle: "md3e",
        seed: "#2456B3",
        css: "body { display: none; }",
      }),
    /未授权|禁止/,
  );

  // Rejects prototype pollution key via JSON.parse("__proto__")
  const protoRaw = JSON.parse(
    '{"schemaVersion":1,"kind":"color-scheme","id":"proto-bad","name":"Bad","description":"desc","targetStyle":"md3e","seed":"#2456B3","__proto__":{"polluted":true}}',
  ) as unknown;
  assert.throws(() => compileDeclarativeThemeJson(protoRaw), /禁止的字段/);

  // Rejects url(...) in shadow
  assert.throws(
    () =>
      compileDeclarativeThemeJson({
        schemaVersion: 1,
        kind: "style-pack",
        id: "bad-url",
        name: "Bad",
        description: "desc",
        targetStyle: "fluent2",
        seed: "#2456B3",
        elevation: { cardLight: "0 1px 2px url(https://evil.invalid)" },
      }),
    /禁止的脚本或外链/,
  );

  // Rejects overshoot easing curve (y > 1)
  assert.throws(
    () =>
      compileDeclarativeThemeJson({
        schemaVersion: 1,
        kind: "style-pack",
        id: "bad-curve",
        name: "Bad",
        description: "desc",
        targetStyle: "fluent2",
        seed: "#2456B3",
        motion: {
          presets: {
            spatialFast: {
              duration: 180,
              easing: "cubic-bezier(0.2, 0, 0, 1.35)",
              distance: 6,
              scale: 0.99,
            },
          },
        },
      }),
    /过冲/,
  );

  // Rejects unreadable low-contrast overrides via HCT contrast gate
  assert.throws(
    () =>
      compileDeclarativeThemeJson({
        schemaVersion: 1,
        kind: "color-scheme",
        id: "low-contrast",
        name: "Low Contrast",
        description: "Unreadable pair",
        targetStyle: "md3e",
        seed: "#2456B3",
        overrides: {
          light: {
            surface: "#F2F2F2",
            "on-surface": "#E0E0E0",
          },
        },
      }),
    /亮度对比不足/,
  );
});

test("/api/themes loads bundled style-packs, blocks unsafe packs, tracks revision hot-reload, and keeps symmetric family", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-p3-themes-"));
  const dataDir = path.join(root, "data");
  const homeDir = path.join(root, "home");
  const themesDir = path.join(dataDir, "themes");
  const serverDir = path.join(root, "dist-server");
  const clientDir = path.join(root, "dist-client");
  fs.mkdirSync(themesDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(serverDir, { recursive: true });
  fs.mkdirSync(clientDir, { recursive: true });
  fs.writeFileSync(path.join(serverDir, "mcp.mjs"), "// mock\n", "utf-8");
  fs.writeFileSync(path.join(clientDir, "index.html"), "<html></html>\n", "utf-8");

  const customDir = path.join(themesDir, "custom-amber");
  fs.mkdirSync(customDir, { recursive: true });
  const writeAmber = (seed: string) => {
    fs.writeFileSync(
      path.join(customDir, "theme.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          kind: "color-scheme",
          id: "custom-amber",
          name: "琥珀自定义",
          targetStyle: "material-you",
          family: "amber",
          seed,
        },
        null,
        2,
      ),
      "utf-8",
    );
  };
  writeAmber("#8C5000");

  const jsPackDir = path.join(themesDir, "unsafe-js-theme");
  fs.mkdirSync(jsPackDir, { recursive: true });
  fs.writeFileSync(
    path.join(jsPackDir, "theme.json"),
    JSON.stringify({
      schemaVersion: 1,
      kind: "color-scheme",
      id: "unsafe-js-theme",
      name: "Unsafe",
      description: "Contains JS",
      targetStyle: "md3e",
      seed: "#3B5CCC",
    }),
    "utf-8",
  );
  fs.writeFileSync(path.join(jsPackDir, "evil.js"), "console.log('nope');\n", "utf-8");

  const published = buildThemePacksSync({
    targetDistDir: path.join(root, "published"), bundledThemes: ["winui3", "material-you"],
  });
  const server = await startArchiveServerAsync({
    bundledThemesDir: path.dirname(published.outFile), strictBundledThemes: true,
    port: 0,
    writeRuntimeFile: false,
    dataDir,
    userHome: homeDir,
    stdioEntryPath: path.join(serverDir, "mcp.mjs"),
    clientDistDir: clientDir,
  });

  try {
    const res1 = (await (await fetch(`${server.url}/api/themes`)).json()) as {
      stylePacks: StylePackPackage[];
      themes: ThemePackage[];
      errors: Array<{ id: string; error: string }>;
    };
    assert.deepEqual(
      res1.stylePacks.map((s) => s.id),
      ["winui3", "material-you"],
    );
    assert.equal(res1.stylePacks[0].craft.dialogLayout, "command-bar");
    assert.equal(res1.stylePacks[1].craft.dialogLayout, "choice-confirm");
    assert.ok(res1.themes.some((t) => t.id === "lapis-azure"));
    assert.ok(res1.themes.some((t) => t.id === "winui-orchid"));
    const amber1 = res1.themes.find((t) => t.id === "custom-amber");
    assert.ok(amber1);
    assert.ok(res1.errors.some((e) => e.id === "unsafe-js-theme"));

    assert.equal(
      resolveCounterpartThemeId("lapis-azure", "winui3", res1.themes, res1.stylePacks),
      "winui-orchid",
    );
    assert.equal(
      resolveCounterpartThemeId("winui-orchid", "material-you", res1.themes, res1.stylePacks),
      "lapis-azure",
    );
    assert.ok(compileThemeCss(amber1).includes("--craft-surface-stroke:"));

    // 同名的独立配色不能覆盖已安装的风格包，预装和手动安装规则相同
    const bundledConflictRes = await fetch(`${server.url}/api/themes/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({
        filename: "winui3.json",
        contentBase64: Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            kind: "color-scheme",
            id: "winui3",
            name: "Conflict",
            seed: "#0078D4",
          }),
          "utf-8",
        ).toString("base64"),
      }),
    });
    assert.equal(bundledConflictRes.status, 400);

    writeAmber("#7A3E00");
    const res2 = (await (await fetch(`${server.url}/api/themes`)).json()) as {
      themes: ThemePackage[];
      errors: Array<{ id: string; error: string }>;
    };
    const amber2 = res2.themes.find((t) => t.id === "custom-amber");
    assert.ok(amber2);
    assert.notEqual(amber2.revision, amber1.revision);
    assert.notEqual(amber2.seed, amber1.seed);
    assert.notEqual(compileThemeCss(amber1), compileThemeCss(amber2));
  } finally {
    await server.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Bare-Skeleton Zero-Pack Invariant: server boots cleanly with 0 plugins & 0 theme packs (single Mica Blue fallback), then dynamically imports/serves/removes .json and .zip theme packs", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-bare-skeleton-"));
  const dataDir = path.join(root, "data");
  const homeDir = path.join(root, "home");
  const emptyPluginsDir = path.join(root, "empty-plugins");
  const emptyThemesDir = path.join(root, "empty-themes");
  const serverDir = path.join(root, "dist-server");
  const clientDir = path.join(root, "dist-client");

  for (const dir of [
    dataDir,
    homeDir,
    emptyPluginsDir,
    emptyThemesDir,
    serverDir,
    clientDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(serverDir, "mcp.mjs"), "// mock\n", "utf-8");
  fs.writeFileSync(path.join(clientDir, "index.html"), "<html></html>\n", "utf-8");

  // 验证 bundledThemes: [] 显式零内置主题包构建输出空列表
  const bareBuildOut = buildThemePacksSync({
    targetDistDir: path.join(root, "bare-dist"),
    bundledThemes: [],
    clean: true,
  });
  assert.equal(bareBuildOut.stylePackCount, 0);
  assert.equal(bareBuildOut.count, 0);

  const server = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir,
    userHome: homeDir,
    builtinPluginsDir: emptyPluginsDir,
    bundledThemesDir: emptyThemesDir,
    strictBundledThemes: true,
    stdioEntryPath: path.join(serverDir, "mcp.mjs"),
    clientDistDir: clientDir,
  });

  try {
    const jsonHeaders = {
      "Content-Type": "application/json",
      Origin: server.url,
    };

    // 1. 裸骨架（0 插件 + 0 主题目录包）健康与兜底验证
    const health = (await (await fetch(`${server.url}/healthz`)).json()) as {
      ok: boolean;
      sources: unknown[];
    };
    assert.equal(health.ok, true);
    assert.deepEqual(health.sources, []);

    const pluginsRes = (await (await fetch(`${server.url}/api/plugins`)).json()) as {
      plugins: unknown[];
      errors: unknown[];
    };
    assert.deepEqual(pluginsRes.plugins, []);
    assert.deepEqual(pluginsRes.errors, []);

    const exportersRes = (await (
      await fetch(`${server.url}/api/exporters`)
    ).json()) as { exporters: unknown[] };
    assert.deepEqual(exportersRes.exporters, []);

    const usageRes = (await (
      await fetch(`${server.url}/api/stats/usage`)
    ).json()) as {
      preferredSourceId?: string;
      sourceVisits: Record<string, unknown>;
    };
    assert.equal(usageRes.preferredSourceId, undefined);
    assert.deepEqual(usageRes.sourceVisits, {});

    const bareThemes = (await (await fetch(`${server.url}/api/themes`)).json()) as {
      stylePacks: StylePackPackage[];
      themes: ThemePackage[];
      errors: unknown[];
    };
    assert.deepEqual(bareThemes.stylePacks, []);
    assert.deepEqual(bareThemes.themes, []);
    assert.deepEqual(bareThemes.errors, []);

    // 校验用户引导与版本偏好持久化接口 (/api/preferences)
    const initPrefs = (await (await fetch(`${server.url}/api/preferences`)).json()) as {
      onboardingCompleted: boolean;
      lastSeenVersion: string;
    };
    assert.equal(initPrefs.onboardingCompleted, false);
    assert.equal(initPrefs.lastSeenVersion, "");

    const patchPrefsRes = await fetch(`${server.url}/api/preferences`, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ onboardingCompleted: true, lastSeenVersion: "1.2.1" }),
    });
    assert.equal(patchPrefsRes.status, 200);
    const updatedPrefs = (await patchPrefsRes.json()) as {
      onboardingCompleted: boolean;
      lastSeenVersion: string;
    };
    assert.equal(updatedPrefs.onboardingCompleted, true);
    assert.equal(updatedPrefs.lastSeenVersion, "1.2.1");

    // 校验裸骨架可自由导入官方模块化多文件 JSONC WinUI3 主题包（本地目录 + ZIP 两种通道）并干净卸载回空列表
    const officialWinUiDir = path.resolve("themes/winui3");
    const importDirRes = await fetch(`${server.url}/api/themes/import-dir`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ dirPath: officialWinUiDir }),
    });
    assert.equal(importDirRes.status, 200);
    const afterWinUi = (await importDirRes.json()) as {
      stylePacks: StylePackPackage[];
      themes: ThemePackage[];
    };
    assert.equal(afterWinUi.stylePacks.length, 1);
    assert.equal(afterWinUi.stylePacks[0].id, "winui3");
    assert.equal(afterWinUi.stylePacks[0].name, "WinUI3");
    assert.equal(afterWinUi.stylePacks[0].craft.dialogLayout, "command-bar");
    assert.deepEqual(
      afterWinUi.themes.map((t) => t.id),
      ["winui-blue", "winui-teal", "winui-green", "winui-orange", "winui-orchid"],
    );
    // 验证安装落盘依然保留模块化多文件结构（manifest.json + style.json + schemes/*.json）与 JSONC 注释
    const installedManifestText = fs.readFileSync(
      path.join(dataDir, "themes", "winui3", "manifest.json"),
      "utf-8",
    );
    assert.ok(installedManifestText.includes("//"));
    assert.equal(
      fs.existsSync(path.join(dataDir, "themes", "winui3", "style.json")),
      true,
    );
    assert.equal(
      fs.existsSync(path.join(dataDir, "themes", "winui3", "schemes", "blue.json")),
      true,
    );

    const delWinUi = await fetch(`${server.url}/api/themes/winui3`, {
      method: "DELETE",
      headers: { Origin: server.url },
    });
    assert.equal(delWinUi.status, 200);

    // 校验带 JSONC 注释与尾逗号的模块化多文件 .zip 主题包导入
    const modularZip = buildTestZip([
      {
        name: "nordic-calm/manifest.json",
        data: Buffer.from(
          `{
            // 模块化 ZIP 主题测试（含行注释与尾逗号）
            "schemaVersion": 1,
            "kind": "style-pack",
            "id": "nordic-calm",
            "name": "北欧静谧",
            "defaultScheme": "arctic",
          }`,
          "utf-8",
        ),
      },
      {
        name: "nordic-calm/style.json",
        data: Buffer.from(
          `{
            /* 块注释测试 */
            "craft": {
              "surfaceMaterial": "flat",
              "controlChrome": "fluent",
              "dialogLayout": "choice-confirm",
            },
          }`,
          "utf-8",
        ),
      },
      {
        name: "nordic-calm/schemes/arctic.json",
        data: Buffer.from(
          `{
            "id": "arctic",
            "name": "极地冰蓝",
            "seed": "#2E6F95",
          }`,
          "utf-8",
        ),
      },
    ]);
    const importModZipRes = await fetch(`${server.url}/api/themes/import`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        filename: "nordic-calm.zip",
        contentBase64: modularZip.toString("base64"),
      }),
    });
    assert.equal(importModZipRes.status, 200);
    const afterModZip = (await importModZipRes.json()) as {
      stylePacks: StylePackPackage[];
      themes: ThemePackage[];
    };
    assert.equal(afterModZip.stylePacks[0].id, "nordic-calm");
    assert.equal(afterModZip.stylePacks[0].craft.dialogLayout, "choice-confirm");
    assert.equal(afterModZip.themes[0].id, "arctic");

    const delModZip = await fetch(`${server.url}/api/themes/nordic-calm`, {
      method: "DELETE",
      headers: { Origin: server.url },
    });
    assert.equal(delModZip.status, 200);

    // 2. 在裸骨架上动态导入零配色 style-pack（colorSystem: "default"）
    const paperInkJson = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        kind: "style-pack",
        id: "paper-ink",
        name: "纸墨高对比",
        description: "零填色自动继承框架预设配色系统的纯平风格包",
        colorSystem: "default",
        craft: {
          surfaceMaterial: "flat",
          controlChrome: "fluent",
          borderWidth: 1,
          controlRadius: 2,
          searchRadius: 4,
          flyoutRadius: 4,
          backdropBlur: 0,
          cardOpacity: 100,
          progressTrackHeight: 2,
          headerChrome: "seamless",
          turnLayout: "cards",
          settingsLayout: "grouped",
          focusRingStyle: "fluent-dual-ring",
        },
      }),
      "utf-8",
    );

    const importStyleRes = await fetch(`${server.url}/api/themes/import`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        filename: "paper-ink.json",
        contentBase64: paperInkJson.toString("base64"),
      }),
    });
    assert.equal(importStyleRes.status, 200);
    const afterStyle = (await importStyleRes.json()) as {
      importedPackId: string;
      stylePacks: StylePackPackage[];
      themes: ThemePackage[];
    };
    assert.equal(afterStyle.importedPackId, "paper-ink");
    assert.deepEqual(
      afterStyle.stylePacks.map((s) => s.id),
      ["paper-ink"],
    );
    // colorSystem: "default" 自动为 paper-ink 生成 4 套框架预设配色
    assert.equal(
      afterStyle.themes.filter((t) => t.targetStyle === "paper-ink").length,
      4,
    );
    assert.equal(afterStyle.stylePacks[0].defaultThemeId, "paper-ink-default");

    // 3. 动态导入带顶层目录包裹与 preview.png 的 .zip 通用配色包（targetStyle: "default"）
    const sakuraZip = buildTestZip([
      {
        name: "sakura-mist/theme.json",
        data: Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            kind: "color-scheme",
            id: "sakura-mist",
            name: "樱霞薄雾",
            description: "跨风格通用樱粉阅读配色",
            targetStyle: "default",
            seed: "#A63D63",
          }),
          "utf-8",
        ),
      },
      {
        name: "sakura-mist/preview.png",
        data: VALID_1X1_PNG,
      },
    ]);

    const importZipRes = await fetch(`${server.url}/api/themes/import`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        filename: "sakura-mist.zip",
        contentBase64: sakuraZip.toString("base64"),
      }),
    });
    assert.equal(importZipRes.status, 200);
    const afterZip = (await importZipRes.json()) as {
      importedPackId: string;
      themes: ThemePackage[];
    };
    assert.equal(afterZip.importedPackId, "sakura-mist");
    const sakuraTheme = afterZip.themes.find((t) => t.packId === "sakura-mist");
    assert.ok(sakuraTheme);
    assert.equal(sakuraTheme?.hasPreview, true);
    assert.equal(sakuraTheme?.targetStyle, "paper-ink");

    // 校验 preview.png 安全响应头
    const previewRes = await fetch(
      `${server.url}/api/themes/sakura-mist/preview.png`,
    );
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.headers.get("content-type"), "image/png");
    assert.equal(previewRes.headers.get("x-content-type-options"), "nosniff");
    const previewBytes = Buffer.from(await previewRes.arrayBuffer());
    assert.deepEqual(previewBytes, VALID_1X1_PNG);

    // 4. 恶意 .zip（路径穿越 / 可执行脚本）与覆盖内置 ID 拦截
    const traversalZip = buildTestZip([
      {
        name: "../escape/theme.json",
        data: paperInkJson,
      },
    ]);
    const badZipRes = await fetch(`${server.url}/api/themes/import`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        filename: "evil.zip",
        contentBase64: traversalZip.toString("base64"),
      }),
    });
    assert.equal(badZipRes.status, 400);

    const defaultReservedRes = await fetch(`${server.url}/api/themes/import`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        filename: "default.json",
        contentBase64: Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            kind: "color-scheme",
            id: "default",
            name: "Reserved",
            seed: "#0078D4",
          }),
          "utf-8",
        ).toString("base64"),
      }),
    });
    assert.equal(defaultReservedRes.status, 400);

    // 5. 全部卸载外部主题包后，主题包列表重新回归干干净净的空数组 []
    const delSakura = await fetch(`${server.url}/api/themes/sakura-mist`, {
      method: "DELETE",
      headers: { Origin: server.url },
    });
    assert.equal(delSakura.status, 200);

    const delPaper = await fetch(`${server.url}/api/themes/paper-ink`, {
      method: "DELETE",
      headers: { Origin: server.url },
    });
    assert.equal(delPaper.status, 200);
    const backToBare = (await delPaper.json()) as {
      stylePacks: StylePackPackage[];
      themes: ThemePackage[];
    };
    assert.deepEqual(backToBare.stylePacks, []);
    assert.deepEqual(backToBare.themes, []);
  } finally {
    await server.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

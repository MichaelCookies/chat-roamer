import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const binExt = process.platform === "win32" ? ".cmd" : "";

function resolveBin(name) {
  return path.join(root, "node_modules", ".bin", `${name}${binExt}`);
}

function runCommand(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: root,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function runSequence(steps) {
  for (const [cmd, args] of steps) {
    const code = await runCommand(cmd, args);
    if (code !== 0) process.exit(code);
  }
}

const task = process.argv[2] || "";

if (task === "check:client") {
  await runSequence([
    [resolveBin("vue-tsc"), ["--noEmit", "-p", "tsconfig.client.json"]],
  ]);
} else if (task === "check:server") {
  await runSequence([
    [resolveBin("tsc"), ["--noEmit", "-p", "tsconfig.server.json"]],
  ]);
} else if (task === "check") {
  await runSequence([
    [resolveBin("vue-tsc"), ["--noEmit", "-p", "tsconfig.client.json"]],
    [resolveBin("tsc"), ["--noEmit", "-p", "tsconfig.server.json"]],
  ]);
} else if (task === "build:client") {
  await runSequence([[resolveBin("vite"), ["build"]]]);
} else if (task === "build:server" || task === "build") {
  const entries = ["index", "mcp", "mcp-codex", "hook-bridge"];
  await runSequence([
    ...(task === "build" ? [[resolveBin("vite"), ["build"]]] : []),
    [resolveBin("esbuild"), [
      ...entries.map((name) => `server/${name}.ts`),
      "--bundle", "--platform=node", "--format=esm", "--target=node22",
      "--external:node:sqlite", "--main-fields=module,main", "--outdir=dist/server", "--out-extension:.js=.mjs",
    ]],
  ]);
} else if (task === "desktop") {
  const clientHtml = path.join(root, "dist", "client", "index.html");
  const serverEntry = path.join(root, "dist", "server", "index.mjs");
  if (!fs.existsSync(clientHtml) || !fs.existsSync(serverEntry) || !fs.existsSync(path.join(root, "dist/server/hook-bridge.mjs"))) {
    await runSequence([[process.execPath, [path.join(root, "scripts", "tasks.mjs"), "build"]]]);
  }
  await runSequence([[resolveBin("electron"), ["."]]]);
} else if (task === "desktop:build") {
  await runSequence([
    [process.execPath, [path.join(root, "scripts", "tasks.mjs"), "build"]],
    [process.execPath, [path.join(root, "scripts", "generate-icon.mjs")]],
    [resolveBin("electron-builder"), ["--win", "nsis", "--config", "electron-builder.yml"]],
  ]);
} else if (task === "test") {
  const testDir = path.join(root, "tests");
  const testFiles = fs
    .readdirSync(testDir)
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => path.join("tests", f));
  await runSequence([[resolveBin("tsx"), ["--test", ...testFiles]]]);
} else {
  console.error(`Unknown task: ${task}`);
  process.exit(1);
}

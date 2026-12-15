import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();

function loadEnvPort() {
  const envPath = path.join(root, ".env.local");
  if (fs.existsSync(envPath)) {
    try {
      const lines = fs.readFileSync(envPath, "utf-8").split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    } catch {
      // ignore
    }
  }
  return Number(process.env.PORT || process.env.WEB_DEV_PORT || 18180);
}

async function isHealthy(baseUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  try {
    const res = await fetch(`${baseUrl}/healthz`, { signal: controller.signal });
    if (!res.ok) return false;
    const body = await res.json();
    return Boolean(body && body.ok === true && Array.isArray(body.sources));
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function openBrowser(targetUrl) {
  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", targetUrl], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
    return;
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  spawn(opener, [targetUrl], {
    detached: true,
    stdio: "ignore",
  }).unref();
}

const port = loadEnvPort();
const url = `http://127.0.0.1:${port}`;

if (await isHealthy(url)) {
  console.log(`[gui] 检测到档案馆服务已在运行，正在打开浏览器: ${url}`);
  openBrowser(url);
  process.exit(0);
}

const clientHtml = path.join(root, "build", "default", "dist", "client", "index.html");
const serverEntry = path.join(root, "build", "default", "dist", "server", "index.mjs");

if (!fs.existsSync(clientHtml) || !fs.existsSync(serverEntry)) {
  console.log("[gui] 首次运行未检测到构建产物，正在执行 npm run build...");
  const build = spawnSync(
    process.execPath,
    [path.join(root, "scripts", "tasks.mjs"), "build"],
    { cwd: root, stdio: "inherit" },
  );
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

console.log(`[gui] 正在启动档案馆服务并唤起网页 GUI: ${url}`);
const child = spawn(process.execPath, ["--no-warnings", serverEntry], {
  cwd: root,
  stdio: "inherit",
});

const shutdown = () => {
  if (!child.killed) {
    child.kill("SIGTERM");
  }
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const deadline = Date.now() + 10_000;
while (Date.now() < deadline) {
  if (child.exitCode !== null) {
    process.exit(child.exitCode);
  }
  if (await isHealthy(url)) {
    openBrowser(url);
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
}

child.on("exit", (code) => {
  process.exit(code ?? 0);
});

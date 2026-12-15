import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { parseProductCliArgs, resolveProductConfig } from "./product-config.mjs";

const root = process.cwd();
const cliOpts = parseProductCliArgs(process.argv.slice(2));
const { product } = resolveProductConfig({ rootDir: root, ...cliOpts });
const roamerProductJson = JSON.stringify(product);
const envPath = path.join(root, ".env.local");
if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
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
    if (!process.env[key]) process.env[key] = val;
  }
}

const apiPort = Number(process.env.API_PORT) || 18181;
const webPort = Number(process.env.WEB_DEV_PORT) || 18180;
const binExt = process.platform === "win32" ? ".cmd" : "";
const tsxBin = path.join(root, "node_modules", ".bin", `tsx${binExt}`);
const viteBin = path.join(root, "node_modules", ".bin", `vite${binExt}`);

function probeHealthz(port) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/healthz",
        method: "GET",
        timeout: 800,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
    req.end();
  });
}

function terminateChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill("SIGTERM");
  } catch {
    child.kill();
  }
}

const apiProc = spawn(tsxBin, ["watch", "server/index.ts"], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
  shell: process.platform === "win32",
  env: {
    ...process.env,
    ROAMER_PRODUCT_JSON: roamerProductJson,
    SERVE_STATIC: "0",
    PORT: String(apiPort),
  },
});

let apiExited = false;
apiProc.once("exit", () => {
  apiExited = true;
});

const deadline = Date.now() + 15000;
let healthy = false;
while (!apiExited && Date.now() < deadline) {
  if (await probeHealthz(apiPort)) {
    healthy = true;
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

if (!healthy) {
  terminateChild(apiProc);
  console.error(`[dev] API http://127.0.0.1:${apiPort}/healthz 启动失败`);
  process.exit(1);
}

console.log(`[dev] API 已就绪: http://127.0.0.1:${apiPort}`);
console.log(`[dev] 正在启动前端: http://127.0.0.1:${webPort}`);

const webProc = spawn(viteBin, [], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
  shell: process.platform === "win32",
  env: {
    ...process.env,
    ROAMER_PRODUCT_JSON: roamerProductJson,
    API_PORT: String(apiPort),
    WEB_DEV_PORT: String(webPort),
  },
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  terminateChild(apiProc);
  terminateChild(webProc);
  setTimeout(() => process.exit(code), 150);
}

apiProc.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 1);
});
webProc.on("exit", (code) => {
  if (!shuttingDown) shutdown(code ?? 1);
});
process.once("SIGINT", () => shutdown(0));
process.once("SIGTERM", () => shutdown(0));

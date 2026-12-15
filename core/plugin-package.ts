import fs from "node:fs";
import path from "node:path";
import { DEFAULT_PLUGIN_ICON, sanitizePluginSvg, validatePluginManifest } from "./plugin-manifest";

export const limits = {
  "manifest.json": 64 * 1024, "main.js": 2 * 1024 * 1024, "icon.svg": 128 * 1024,
  "README.md": 128 * 1024, LICENSE: 128 * 1024,
};
export type PackageFile = keyof typeof limits;
export const requiredFiles = ["manifest.json", "main.js", "icon.svg"] as const;

export function assertPluginId(id: string) {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id) || id === "constructor" || /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(id)) {
    throw new Error("插件 ID 无效");
  }
}

export function checkedDirectory(dir: string) {
  const absolute = path.resolve(dir);
  const real = fs.realpathSync.native(absolute);
  if (!fs.lstatSync(absolute).isDirectory() || path.relative(absolute, real)) throw new Error("插件目录不能经过链接或目录联接");
  return real;
}

function readFile(dir: string, name: PackageFile) {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.size > limits[name] || stat.nlink !== 1n) throw new Error(`${name} 超过限制或不是独立普通文件`);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    // Windows Electron 35 的 lstat.dev 恒为 0，fstat.dev 则返回卷号。
    const hasDevice = !(process.platform === "win32" && process.versions.electron && stat.dev === 0n);
    if (!opened.isFile() || (hasDevice && opened.dev !== stat.dev) || opened.ino !== stat.ino || opened.nlink !== 1n ||
        opened.size !== stat.size || path.relative(file, fs.realpathSync.native(file))) throw new Error(`${name} 在读取时发生变化`);
    const buf = Buffer.alloc(Number(opened.size) + 1);
    let used = 0;
    while (used < buf.length) {
      const n = fs.readSync(fd, buf, used, buf.length - used, used);
      if (!n) break;
      used += n;
    }
    if (used !== Number(opened.size)) throw new Error(`${name} 在读取时发生变化`);
    return buf.subarray(0, used);
  } finally { fs.closeSync(fd); }
}

export function readPluginPackage(input: string, strict = true) {
  const dir = checkedDirectory(input);
  const decode = (buf: Buffer) => new TextDecoder("utf-8", { fatal: true }).decode(buf);
  const manifest = validatePluginManifest(JSON.parse(decode(readFile(dir, "manifest.json"))));
  assertPluginId(manifest.id);
  const code = decode(readFile(dir, "main.js"));
  if (strict && !code.trim()) throw new Error("main.js 不能为空");
  let icon = DEFAULT_PLUGIN_ICON;
  try {
    const svg = sanitizePluginSvg(decode(readFile(dir, "icon.svg")));
    if (!svg) throw new Error("icon.svg 未通过安全校验");
    icon = svg;
  } catch (error) { if (strict) throw error; }
  const documents: Partial<Record<PackageFile, Buffer>> = {};
  if (strict) for (const name of ["README.md", "LICENSE"] as const) {
    if (fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })) documents[name] = readFile(dir, name);
  }
  return { dir, manifest, code, icon, documents };
}
export type PluginPackage = ReturnType<typeof readPluginPackage>;

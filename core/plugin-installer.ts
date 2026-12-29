import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PluginHost, InstallInfo } from "./plugin-host";
import { validatePluginManifest } from "./plugin-manifest";
import { assertPluginId, checkedDirectory, limits, readPluginPackage, requiredFiles, type PackageFile } from "./plugin-package";

export interface GithubOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** 所有输入均重建为固定 HTTPS Raw 地址，禁止任意主机、重定向和相对路径。 */
export function githubBase(spec: string) {
  const raw = spec.trim().replace(/\/$/, "");
  if (!raw || /[\\?#\x00-\x20]/.test(raw) || raw.length > 2048) throw new Error("无效的 GitHub 地址");
  let owner: string, repo: string, ref = "HEAD", subpath: string[] = [];
  if (raw.includes(":")) {
    const match = /^https:\/\/(github\.com|raw\.githubusercontent\.com)\/(.+)$/i.exec(raw);
    if (!match) throw new Error("仅支持 GitHub 官方 HTTPS 地址");
    const parts = match[2].split("/").map(part => decodeURIComponent(part));
    [owner, repo] = parts;
    if (match[1].toLowerCase() === "github.com") {
      if (parts.length > 2) {
        if (parts[2] !== "tree" || !parts[3]) throw new Error("请提供仓库或 tree 地址");
        ref = parts[3]; subpath = parts.slice(4);
      }
    } else {
      ref = parts[2]; subpath = parts.slice(3);
      if (subpath.at(-1) === "manifest.json") subpath.pop();
    }
  } else {
    const match = /^([^/]+)\/([^/@]+)(?:@(.+))?$/.exec(raw);
    if (!match) throw new Error("请提供 owner/repo 或 owner/repo@ref");
    [, owner, repo] = match;
    ref = match[3] ?? "HEAD";
  }
  const segments = [owner, repo, ...(ref ?? "").split("/"), ...subpath];
  if (!/^[a-z0-9-]+$/i.test(owner) || !repo || !/^[\w.-]+$/.test(repo) ||
      segments.some(part => !part || part === "." || part === ".." || /[\\/\x00-\x1f]/.test(part))) throw new Error("无效的 GitHub 仓库或路径");
  return "https://raw.githubusercontent.com/" + segments.map(encodeURIComponent).join("/");
}

async function download(base: string, name: PackageFile, options: GithubOptions) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error(`下载 ${name} 超时`)), options.timeoutMs ?? 15_000);
  try {
    const response = await (options.fetchImpl ?? fetch)(`${base}/${name}`, {
      redirect: "error", signal: controller.signal, credentials: "omit",
    });
    if (!response.ok || !response.body || response.redirected) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`无法下载 ${name}（HTTP ${response.status}）`);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      if (Number(response.headers.get("content-length")) > limits[name]) throw new Error(`${name} 超过大小限制`);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limits[name]) throw new Error(`${name} 超过大小限制`);
        chunks.push(value);
      }
      return Buffer.concat(chunks, total);
    } catch (error) {
      void reader.cancel().catch(() => {});
      controller.abort();
      throw error;
    } finally { reader.releaseLock(); }
  } finally { clearTimeout(timeout); }
}

function inside(parent: string, dir: string) {
  const rel = path.relative(parent, dir);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

export class PluginInstaller {
  constructor(readonly host: PluginHost, private readonly githubOptions: GithubOptions = {}) {}

  private storage() {
    if (!this.host.dataDir) throw new Error("请指定插件数据目录");
    const root = path.join(this.host.dataDir, "plugins");
    fs.mkdirSync(root, { recursive: true });
    return checkedDirectory(root);
  }
  private checkId(id: string) {
    assertPluginId(id);
    if (this.host.isBuiltin(id)) throw new Error(`不能覆盖内置插件 ${id}`);
  }

  installLocal(dirPath: string, mode: "copy" | "link" = "copy") {
    if (!dirPath?.trim() || !["copy", "link"].includes(mode)) throw new Error("请指定本地插件目录和有效的安装方式");
    const pkg = readPluginPackage(dirPath);
    const id = pkg.manifest.id;
    this.checkId(id);
    const root = this.storage();
    if (inside(root, pkg.dir)) throw new Error("请从受管插件目录外导入开发包");
    const info = { sourceSpec: pkg.dir, installedAt: new Date().toISOString() };
    if (mode === "link") {
      this.host.transaction(() => {
        this.host.refresh();
        if (fs.lstatSync(path.join(root, id), { throwIfNoEntry: false })) throw new Error("请先移除同名的本地副本");
        this.host.install(pkg, { ...info, installMode: mode, localDir: pkg.dir });
      });
    } else {
      this.commit(root, { ...pkg.documents, "manifest.json": JSON.stringify(pkg.manifest), "main.js": pkg.code, "icon.svg": pkg.icon },
        { ...info, installMode: mode });
    }
    return id;
  }

  async installFromGithub(repoOrUrl: string, options: GithubOptions = {}) {
    const base = githubBase(repoOrUrl);
    const contents: Partial<Record<PackageFile, Buffer>> = {};
    for (const name of requiredFiles) {
      const bytes = await download(base, name, { ...this.githubOptions, ...options });
      if (name === "manifest.json") {
        const manifest = validatePluginManifest(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
        this.checkId(manifest.id);
      }
      contents[name] = bytes;
    }
    return this.commit(this.storage(), contents, { installMode: "github", sourceSpec: repoOrUrl, installedAt: new Date().toISOString() });
  }

  private commit(root: string, files: Partial<Record<PackageFile, string | Buffer>>, info: InstallInfo) {
    const stage = fs.mkdtempSync(path.join(root, ".install-"));
    try {
      for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(stage, name), value, { flag: "wx", mode: 0o600 });
      const pkg = readPluginPackage(stage);
      const id = pkg.manifest.id;
      this.checkId(id);
      return this.host.transaction(() => {
        const state = this.host.installation(id);
        if (state?.installMode === "link") throw new Error("请先解除同名的开发链接");
        fs.writeFileSync(path.join(stage, "icon.svg"), pkg.icon);
        const target = path.join(root, id);
        const backup = path.join(root, `.previous-${randomUUID()}`);
        const replace = fs.lstatSync(target, { throwIfNoEntry: false });
        if (replace) {
          if (!state?.installedAt || !replace.isDirectory()) throw new Error("拒绝覆盖未受管的同名目录");
          checkedDirectory(target);
          fs.renameSync(target, backup);
        }
        let published = false;
        try {
          fs.renameSync(stage, target);
          published = true;
          this.host.install({ ...pkg, dir: target }, info);
        } catch (error) {
          if (published) fs.renameSync(target, stage);
          if (replace) fs.renameSync(backup, target);
          throw error;
        }
        if (replace) fs.rmSync(backup, { recursive: true, force: true });
        return id;
      });
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }

  removePlugin(id: string) {
    assertPluginId(id);
    return this.host.transaction(() => this.removeRegistered(id));
  }

  private removeRegistered(id: string) {
    const state = this.host.installation(id);
    // 预装与开发链接只撤销当前数据目录的登记，不改发行文件或开发目录。
    if (state?.installMode === "builtin" || state?.installMode === "link") {
      this.host.unregister(id);
      return id;
    }
    const root = this.storage();
    const target = path.resolve(root, id);
    if (path.dirname(target) !== root || (!state && !this.host.manifest(id))) throw new Error("未知插件或目录无效");
    if (!fs.lstatSync(target, { throwIfNoEntry: false })) {
      this.host.unregister(id);
      return id;
    }
    checkedDirectory(target);
    const removed = path.join(root, `.remove-${randomUUID()}`);
    fs.renameSync(target, removed);
    try { this.host.unregister(id); }
    catch (error) { fs.renameSync(removed, target); throw error; }
    fs.rmSync(removed, { recursive: true, force: true });
    return id;
  }
}

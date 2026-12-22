import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const rawArg = (process.argv[2] || "").trim();
const version = (rawArg || String(pkg.version || "")).replace(/^v/i, "");
const outArg = (process.argv[3] || "").trim();

const notesPath = path.join(root, "shared", "release-notes.json");
const doc = fs.existsSync(notesPath)
  ? JSON.parse(fs.readFileSync(notesPath, "utf8"))
  : { releases: {} };
const entry = doc?.releases?.[version];

const lines = [];
if (entry) {
  if (entry.subtitle) {
    lines.push(String(entry.subtitle).trim(), "");
  }
  if (Array.isArray(entry.items) && entry.items.length > 0) {
    lines.push("## 更新内容", "");
    for (const item of entry.items) {
      const badge = item.badge ? `【${item.badge}】` : "";
      lines.push(`- **${badge}${item.title}**：${item.summary}`);
    }
    lines.push("");
  }
} else {
  lines.push(`会话漫游机 (ChatRoamer) v${version} 自动构建发布。`, "");
}

const manifestName = version.includes("-") ? "beta.yml" : "latest.yml";
lines.push(
  "## 安装包说明",
  "",
  `- **直接下载并运行**：\`ChatRoamer-Setup-${version}.exe\`（Windows x64 安装程序）`,
  `- 文件校验和：\`SHA256SUMS.txt\``,
  `- 自动更新元数据（无需手动下载）：\`ChatRoamer-Setup-${version}.exe.blockmap\`、\`${manifestName}\``,
  "",
);

const markdown = `${lines.join("\n").trim()}\n`;
if (outArg) {
  const outPath = path.resolve(root, outArg);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, markdown, "utf8");
} else {
  process.stdout.write(markdown);
}

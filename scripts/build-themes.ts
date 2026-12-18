import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildThemePacksSync } from "../core/theme-loader";

export { buildThemePacksSync };

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const args = process.argv.slice(2);
  let targetDistDir = path.join(process.cwd(), "dist");
  let clean = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--dist" && i + 1 < args.length) {
      targetDistDir = path.resolve(args[++i]);
    } else if (args[i] === "--clean") {
      clean = true;
    }
  }
  let bundledThemes: string[] | undefined;
  if (process.env.ROAMER_PRODUCT_JSON?.trim()) {
    try {
      const prod = JSON.parse(process.env.ROAMER_PRODUCT_JSON) as {
        bundledThemes?: unknown;
      };
      if (Array.isArray(prod.bundledThemes)) {
        bundledThemes = prod.bundledThemes.filter(
          (x): x is string => typeof x === "string",
        );
      }
    } catch {
      // ignore invalid product json
    }
  }
  const res = buildThemePacksSync({
    rootDir: process.cwd(),
    targetDistDir,
    bundledThemes,
    clean,
  });
  console.log(
    `[themes] Built ${res.stylePackCount} style pack(s), ${res.count} scheme(s) -> ${path.relative(process.cwd(), res.outFile)}`,
  );
}

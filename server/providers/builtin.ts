import { builtinHost } from "../../core/plugin-host";
import { packageSource } from "./package-source";

export const BUILTIN_SOURCE_PLUGINS = builtinHost.listPlugins()
  .filter(plugin => plugin.kind === "source")
  .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
  .map(packageSource);

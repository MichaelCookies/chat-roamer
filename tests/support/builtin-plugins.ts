import { after } from "node:test";
import { PluginHost } from "../../core/plugin-host";
import { packageSource } from "../../server/providers/package-source";

// 只有显式测试完整发行清单的用例才需要这份独立宿主。业务服务使用各自的 registry.pluginHost。
export const builtinHost = new PluginHost({});
after(() => builtinHost.dispose());

export const BUILTIN_SOURCE_PLUGINS = builtinHost.listPlugins()
  .filter(plugin => plugin.kind === "source")
  .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
  .map(packageSource);

import { ALL_DECLARED_CSS_VARS } from "./theme-core";
import { THEME_COMPONENT_REGISTRY, ThemeComponentContractError } from "./theme-component-rules";

export * from "./theme-component-rules";

export function validateComponentRegistryTokens(): void {
  for (const spec of Object.values(THEME_COMPONENT_REGISTRY)) {
    for (const token of spec.tokens) {
      if (!ALL_DECLARED_CSS_VARS.has(token)) {
        throw new ThemeComponentContractError(
          "UNKNOWN_THEME_TOKEN",
          `组件 "${spec.id}" 声明了未在 ALL_DECLARED_CSS_VARS 注册的主题令牌：${token}`,
        );
      }
    }
  }
}

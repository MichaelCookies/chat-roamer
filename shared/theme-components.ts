import { ALL_DECLARED_CSS_VARS, UI_CONTRACT_VAR_SET } from "./theme-contract";
import {
  THEME_COMPONENT_REGISTRY,
  ThemeComponentContractError,
  type ThemeComponentSpec,
} from "./theme-component-rules";

export * from "./theme-component-rules";

export function validateComponentRegistryTokens(
  registry: Readonly<Record<string, ThemeComponentSpec>> = THEME_COMPONENT_REGISTRY,
): void {
  for (const spec of Object.values(registry)) {
    for (const token of spec.tokens) {
      if (!ALL_DECLARED_CSS_VARS.has(token)) {
        throw new ThemeComponentContractError(
          "UNKNOWN_THEME_TOKEN",
          `组件 "${spec.id}" 声明了未在 ALL_DECLARED_CSS_VARS 注册的主题令牌：${token}`,
        );
      }
    }
    for (const uiVar of spec.uiContractVars ?? []) {
      if (!ALL_DECLARED_CSS_VARS.has(uiVar) || !UI_CONTRACT_VAR_SET.has(uiVar)) {
        throw new ThemeComponentContractError(
          "UNKNOWN_THEME_TOKEN",
          `组件 "${spec.id}" 声明了未在 UI_CONTRACT_VAR_KEYS 注册的契约令牌：${uiVar}`,
        );
      }
    }
  }
}

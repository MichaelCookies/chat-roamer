import { computed, type ComputedRef } from "vue";
import {
  resolveUiComponentAttrs,
  type ThemeComponentId,
} from "../../shared/theme-components";

export function useUiComponent(
  id: ThemeComponentId,
  variantGetter?: () => Record<string, string | undefined>,
): ComputedRef<Record<string, string>> {
  return computed(() => resolveUiComponentAttrs(id, variantGetter ? variantGetter() : {}));
}

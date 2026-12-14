import assert from "node:assert/strict";
import test from "node:test";
import {
  MD3_COLOR_ROLE_KEYS,
  builtinThemes,
  compileThemeCss,
} from "../shared/theme";

test("all builtin MD3E themes compile valid @layer tokens CSS with 45 color roles", () => {
  assert.equal(builtinThemes.length, 4);
  for (const theme of builtinThemes) {
    const css = compileThemeCss(theme);
    assert.ok(css.startsWith("@layer tokens{"));
    assert.ok(css.includes('[data-theme-variant="light"]'));
    assert.ok(css.includes('[data-theme-variant="dark"]'));
    assert.ok(css.includes('[data-md3e-scheme="standard"]'));
    for (const role of MD3_COLOR_ROLE_KEYS) {
      assert.ok(
        css.includes(`--m3-${role}:`),
        `Theme ${theme.id} missing --m3-${role}`,
      );
    }
  }
});

import {
  FORBIDDEN_BUSINESS_HTML_TAGS,
  FORBIDDEN_BUSINESS_PRIMITIVE_CLASSES,
  RAW_CLICKABLE_HTML_TAGS,
  THEME_COMPONENT_REGISTRY,
  ThemeComponentContractError,
} from "./theme-component-registry";
export * from "./theme-component-registry";

function extractVueTemplateWithOffset(source: string): { content: string; offset: number } {
  const start = source.indexOf("<template>");
  const end = source.lastIndexOf("</template>");
  if (start < 0 || end < start) return { content: "", offset: 0 };
  const offset = start + "<template>".length;
  // 用等长空白替换注释，保留原始字符偏移以计算精确行号
  const raw = source.slice(offset, end);
  const content = raw.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\r\n]/g, " "));
  return { content, offset };
}

function lineNumberAt(fullSource: string, index: number): number {
  return fullSource.slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

const REGISTERED_UI_COMPONENT_NAMES = new Set<string>(
  Object.values(THEME_COMPONENT_REGISTRY).map((spec) => spec.vueComponentName),
);

const HARDCODED_INLINE_STYLE_RE =
  /(#[0-9a-fA-F]{3,8}\b|rgba?\s*\(|hsla?\s*\(|box-shadow\s*:|boxShadow\s*:|backdrop-filter\s*:|backdropFilter\s*:)/i;

const INLINE_SURFACE_CHROME_RE =
  /(?<![A-Za-z0-9_-])(background(?:-color|-image|-clip)?|backgroundColor|backgroundImage|backgroundClip|border(?:-(?:radius|top|bottom|left|right|color|width|style|inline|block|start|end))?|borderRadius|borderTop|borderBottom|borderLeft|borderRight|borderColor|borderWidth|borderStyle|outline(?:-(?:color|width|style|offset))?|outlineColor|outlineWidth|outlineStyle|outlineOffset)\s*:/i;

function stripJsCommentsPreserveLines(src: string): string {
  return src.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (match, strLiteral: string | undefined) =>
      strLiteral !== undefined ? strLiteral : match.replace(/[^\r\n]/g, " "),
  );
}

function extractVueScriptsWithOffset(vueSource: string): Array<{ content: string; offset: number }> {
  const scripts: Array<{ content: string; offset: number }> = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of vueSource.matchAll(re)) {
    const full = match[0];
    const body = match[1] ?? "";
    const openEnd = full.indexOf(">");
    if (openEnd === -1) continue;
    scripts.push({
      content: stripJsCommentsPreserveLines(body),
      offset: (match.index ?? 0) + openEnd + 1,
    });
  }
  return scripts;
}

const PRIMITIVE_CLASS_RE = new RegExp(
  `(?<![A-Za-z0-9_-])(${FORBIDDEN_BUSINESS_PRIMITIVE_CLASSES.join("|")})(?![A-Za-z0-9_-])`,
);

const RAW_CLICKABLE_TAG_SET = new Set<string>(RAW_CLICKABLE_HTML_TAGS);

export function extractDefinedCssClasses(cssSources: readonly string[]): Set<string> {
  const classes = new Set<string>();
  for (const raw of cssSources) {
    const clean = raw.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of clean.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)) {
      classes.add(match[1]);
    }
  }
  return classes;
}

function collectClassLiteralsFromExpression(
  expr: string,
  baseOffset: number,
  fullSource: string,
): Array<{ name: string; line: number }> {
  const out: Array<{ name: string; line: number }> = [];
  const strRe = /'([a-zA-Z][a-zA-Z0-9_ -]*)'|"([a-zA-Z][a-zA-Z0-9_ -]*)"/g;
  for (const match of expr.matchAll(strRe)) {
    const idx = match.index ?? 0;
    const before = expr.slice(Math.max(0, idx - 12), idx);
    // 跳过比较运算右侧的枚举值（例如 variant === 'ref'、size !== 'sm'）
    if (/[!=]==?\s*$/.test(before)) continue;
    const raw = (match[1] ?? match[2] ?? "").trim();
    if (!raw) continue;
    const line = lineNumberAt(fullSource, baseOffset + idx);
    for (const tok of raw.split(/\s+/)) {
      if (tok) out.push({ name: tok, line });
    }
  }
  return out;
}

export function validateUiComponentCssClasses(
  relPath: string,
  vueSource: string,
  definedClasses: ReadonlySet<string>,
): void {
  const normalizedPath = relPath.replace(/\\/g, "/");
  const { content: template, offset } = extractVueTemplateWithOffset(vueSource);
  const missing: Array<{ name: string; line: number }> = [];
  const seen = new Set<string>();

  const record = (name: string, line: number) => {
    if (!definedClasses.has(name) && !seen.has(name)) {
      seen.add(name);
      missing.push({ name, line });
    }
  };

  if (template) {
    const tagRe = /<([A-Za-z][A-Za-z0-9-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
    for (const match of template.matchAll(tagRe)) {
      const attrs = match[2] ?? "";
      const attrBaseOffset = offset + (match.index ?? 0) + match[1].length + 1;

      for (const staticCls of attrs.matchAll(/(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const val = (staticCls[1] ?? staticCls[2] ?? "").trim();
        const line = lineNumberAt(vueSource, attrBaseOffset + (staticCls.index ?? 0));
        for (const tok of val.split(/\s+/)) {
          if (tok) record(tok, line);
        }
      }

      for (const dynCls of attrs.matchAll(/(?:^|\s)(?::|v-bind:)class\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const expr = dynCls[1] ?? dynCls[2] ?? "";
        const exprOffset = attrBaseOffset + (dynCls.index ?? 0);
        for (const item of collectClassLiteralsFromExpression(expr, exprOffset, vueSource)) {
          record(item.name, item.line);
        }
      }
    }
  }

  const computedMatch = /const\s+classes\s*=\s*computed\s*\([\s\S]*?\n\}\);/.exec(vueSource);
  if (computedMatch) {
    for (const item of collectClassLiteralsFromExpression(
      computedMatch[0],
      computedMatch.index,
      vueSource,
    )) {
      record(item.name, item.line);
    }
  }

  if (missing.length === 0) return;
  const details = missing.map((m) => `${normalizedPath}:${m.line} ".${m.name}"`).join("、");
  throw new ThemeComponentContractError(
    "UNDEFINED_UI_CSS_CLASS",
    `受管组件引用了未在 src/styles/*.css 定义的幽灵类名：${details}`,
  );
}

const BARE_VARIANT_COMPONENTS = new Set(["UiButton", "UiIconButton", "UiMenuItem"]);

export function collectVueTemplateViolations(
  relPath: string,
  vueSource: string,
  definedClasses?: ReadonlySet<string>,
): ThemeComponentContractError[] {
  const normalizedPath = relPath.replace(/\\/g, "/");
  if (normalizedPath.startsWith("src/components/ui/")) return [];

  const violations: ThemeComponentContractError[] = [];

  // 1. 禁止业务 .vue 文件自建 <style> 块手搓组件样式
  const strippedComments = vueSource.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\r\n]/g, " "));
  const styleMatch = /<style(?=[\s>/])/i.exec(strippedComments);
  if (styleMatch) {
    violations.push(
      new ThemeComponentContractError(
        "FORBIDDEN_BUSINESS_STYLE_BLOCK",
        `${normalizedPath}:${lineNumberAt(vueSource, styleMatch.index)} 检测到业务文件内建 <style> 块，禁止手搓组件样式`,
      ),
    );
  }

  const { content: template, offset } = extractVueTemplateWithOffset(vueSource);
  if (!template) return violations;

  // 2. 禁止裸 HTML 交互控件标签
  for (const tag of FORBIDDEN_BUSINESS_HTML_TAGS) {
    const re = new RegExp(`<${tag}(?=[\\s>/])`, "gi");
    const match = re.exec(template);
    if (match) {
      const line = lineNumberAt(vueSource, offset + match.index);
      violations.push(
        new ThemeComponentContractError(
          "FORBIDDEN_RAW_HTML_CONTROL",
          `${normalizedPath}:${line} 检测到手搓裸 HTML 控件 <${tag}>，必须改用 src/components/ui/ 纳管的 Ui* 组件`,
        ),
      );
    }
  }

  // 逐个扫描模板开始标签
  const tagRe = /<([A-Za-z][A-Za-z0-9-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  for (const match of template.matchAll(tagRe)) {
    const tagName = match[1];
    const attrs = match[2] ?? "";
    const absPos = offset + (match.index ?? 0);
    const line = lineNumberAt(vueSource, absPos);

    // 3. 禁止使用未在 THEME_COMPONENT_REGISTRY 注册的 <Ui*> 组件
    if (/^Ui[A-Z]/.test(tagName) && !REGISTERED_UI_COMPONENT_NAMES.has(tagName)) {
      violations.push(
        new ThemeComponentContractError(
          "UNREGISTERED_UI_COMPONENT",
          `${normalizedPath}:${line} 使用了未注册组件 <${tagName}>，必须先登记到 THEME_COMPONENT_REGISTRY`,
        ),
      );
    }

    // 4. 禁止在 <Ui*> 上使用 unstyled 逃生舱
    if (/^Ui[A-Z]/.test(tagName) && /(?:^|\s)(?::?unstyled)(?=[\s=/]|$)/.test(attrs)) {
      violations.push(
        new ThemeComponentContractError(
          "FORBIDDEN_UNSTYLED_ESCAPE_HATCH",
          `${normalizedPath}:${line} <${tagName}> 禁止使用 unstyled 逃生舱，请使用已注册的标准变体`,
        ),
      );
    }

    // 5. 禁止业务层直接使用受管原语 CSS 类名（md3e-btn/card/badge/switch...）
    for (const clsMatch of attrs.matchAll(/(?:^|\s)(?::|v-bind:)?class\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const clsValue = clsMatch[1] ?? clsMatch[2] ?? "";
      const hit = PRIMITIVE_CLASS_RE.exec(clsValue);
      if (hit) {
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_RAW_PRIMITIVE_CLASS",
            `${normalizedPath}:${line} <${tagName}> 退回或直接手写了受管原语类名 "${hit[1]}"，请改用对应 Ui* 组件或注册变体`,
          ),
        );
        break;
      }
    }

    // 6. 禁止模板内联硬编码颜色/阴影，以及禁止在业务层用内联 style/:style 手搓卡片/边框/底色/圆角外壳
    for (const stMatch of attrs.matchAll(/(?:^|\s)(?::|v-bind:)?style\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const stValue = stMatch[1] ?? stMatch[2] ?? "";
      const hardcodedHit = HARDCODED_INLINE_STYLE_RE.exec(stValue);
      if (hardcodedHit) {
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_INLINE_HARDCODED_STYLE",
            `${normalizedPath}:${line} <${tagName}> 内联样式包含硬编码视觉值 "${hardcodedHit[1]}"，必须通过主题契约令牌驱动`,
          ),
        );
        break;
      }
      const surfaceHit = INLINE_SURFACE_CHROME_RE.exec(stValue);
      if (surfaceHit) {
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_INLINE_SURFACE_CHROME",
            `${normalizedPath}:${line} <${tagName}> 禁止通过内联 style 手搓表面外壳属性 "${surfaceHit[1]}"，请改用已注册 Ui* 组件（如 UiCard / UiAlert / UiCodeBlock）或 src/styles/*.css 语义类`,
          ),
        );
        break;
      }
    }

    // 7. 禁止小写原生非按钮容器绑定 @click="..."（仅允许纯修饰符冒泡拦截如 @click.stop）
    if (
      RAW_CLICKABLE_TAG_SET.has(tagName) &&
      /(?:^|\s)(?:@click|v-on:click)(?:\.[a-z]+)*\s*=/.test(attrs)
    ) {
      violations.push(
        new ThemeComponentContractError(
          "FORBIDDEN_RAW_CLICKABLE_ELEMENT",
          `${normalizedPath}:${line} 原生标签 <${tagName}> 禁止直接绑定 @click 处理函数，请改用 UiButton / UiIconButton / UiCard 等交互组件`,
        ),
      );
    }
    // 8. 业务层使用 variant="bare" 时必须挂载已在 src/styles/*.css 定义的真实类名
    if (
      BARE_VARIANT_COMPONENTS.has(tagName) &&
      /(?:^|\s)variant\s*=\s*(?:"bare"|'bare')/.test(attrs)
    ) {
      const staticClsMatch = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs);
      const firstToken = (staticClsMatch?.[1] ?? staticClsMatch?.[2] ?? "").trim().split(/\s+/)[0] ?? "";
      if (!firstToken) {
        violations.push(
          new ThemeComponentContractError(
            "UNDEFINED_UI_CSS_CLASS",
            `${normalizedPath}:${line} <${tagName} variant="bare"> 未提供任何静态 class，可能导致按钮退化为原生样式`,
          ),
        );
      } else if (definedClasses && !definedClasses.has(firstToken)) {
        violations.push(
          new ThemeComponentContractError(
            "UNDEFINED_UI_CSS_CLASS",
            `${normalizedPath}:${line} <${tagName} variant="bare"> 引用的主类名 ".${firstToken}" 未在 src/styles/*.css 中定义`,
          ),
        );
      }
    }
  }

  // 9. 禁止在 <script> 中拼装表面外壳或硬编码阴影样式再通过 :style 绕过模板门禁
  if (/(?:^|\s)(?::|v-bind:)style\s*=/.test(template)) {
    for (const script of extractVueScriptsWithOffset(vueSource)) {
      const hardcodedHit = HARDCODED_INLINE_STYLE_RE.exec(script.content);
      if (hardcodedHit) {
        const line = lineNumberAt(vueSource, script.offset + hardcodedHit.index);
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_INLINE_HARDCODED_STYLE",
            `${normalizedPath}:${line} 检测到 <script> 拼装硬编码视觉样式 "${hardcodedHit[1]}" 并配合 :style 注入，禁止绕过主题令牌`,
          ),
        );
      }
      const surfaceHit = INLINE_SURFACE_CHROME_RE.exec(script.content);
      if (surfaceHit) {
        const line = lineNumberAt(vueSource, script.offset + surfaceHit.index);
        violations.push(
          new ThemeComponentContractError(
            "FORBIDDEN_INLINE_SURFACE_CHROME",
            `${normalizedPath}:${line} 检测到 <script> 拼装内联表面外壳属性 "${surfaceHit[1]}" 并配合 :style 注入，禁止绕过 Ui* 组件与样式表`,
          ),
        );
      }
    }
  }

  return violations;
}

export function validateVueTemplateGovernance(
  relPath: string,
  vueSource: string,
  definedClasses?: ReadonlySet<string>,
): void {
  const violations = collectVueTemplateViolations(relPath, vueSource, definedClasses);
  if (violations.length === 0) return;
  if (violations.length === 1) throw violations[0];
  throw new ThemeComponentContractError(
    violations[0].code,
    `发现 ${violations.length} 处组件治理违规:\n${violations.map((v) => `  - ${v.message}`).join("\n")}`,
  );
}

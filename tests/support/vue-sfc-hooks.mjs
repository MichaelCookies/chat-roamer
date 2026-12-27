import crypto from "node:crypto";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  compileScript,
  compileTemplate,
  parse,
  rewriteDefault,
} from "@vue/compiler-sfc";
import { transform } from "esbuild";

const sfcFs = {
  fileExists(file) {
    return fs.existsSync(file);
  },
  readFile(file) {
    return fs.readFileSync(file, "utf8");
  },
  realpath(file) {
    return fs.realpathSync(file);
  },
};

function stripQuery(urlOrSpecifier) {
  const qIdx = urlOrSpecifier.indexOf("?");
  return qIdx >= 0 ? urlOrSpecifier.slice(0, qIdx) : urlOrSpecifier;
}

export async function resolve(specifier, context, nextResolve) {
  const cleanSpec = stripQuery(specifier);
  if (cleanSpec.endsWith(".vue") || cleanSpec.endsWith(".css")) {
    if (specifier.startsWith("file://")) {
      return { url: specifier, shortCircuit: true };
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL) {
      const parentBase = stripQuery(context.parentURL);
      return { url: new URL(specifier, parentBase).href, shortCircuit: true };
    }
    if (fs.existsSync(cleanSpec)) {
      return { url: pathToFileURL(cleanSpec).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  const cleanUrl = stripQuery(url);
  if (cleanUrl.endsWith(".css")) {
    return {
      format: "module",
      source: "export default {};\n",
      shortCircuit: true,
    };
  }

  if (!cleanUrl.endsWith(".vue")) {
    return nextLoad(url, context);
  }

  const filename = fileURLToPath(cleanUrl);
  const rawSource = fs.readFileSync(filename, "utf8");
  const { descriptor, errors } = parse(rawSource, { filename });
  if (errors.length > 0) {
    throw errors[0];
  }

  const scopeId = crypto
    .createHash("sha256")
    .update(filename)
    .digest("hex")
    .slice(0, 8);
  const hasScoped = descriptor.styles.some((s) => Boolean(s.scoped));

  let tsSource = "";
  if (descriptor.script || descriptor.scriptSetup) {
    const canInline = Boolean(descriptor.scriptSetup && descriptor.template);
    const compiledScript = compileScript(descriptor, {
      id: scopeId,
      inlineTemplate: canInline,
      fs: sfcFs,
      templateOptions: descriptor.template
        ? {
            filename,
            id: scopeId,
            scoped: hasScoped,
          }
        : undefined,
    });

    if (canInline || !descriptor.template) {
      if (hasScoped) {
        const rewritten = rewriteDefault(
          compiledScript.content,
          "__sfc_main__",
          ["typescript"],
        );
        tsSource = `${rewritten}\n__sfc_main__.__scopeId = "data-v-${scopeId}";\nexport default __sfc_main__;\n`;
      } else {
        tsSource = compiledScript.content;
      }
    } else {
      const rewritten = rewriteDefault(
        compiledScript.content,
        "__sfc_main__",
        ["typescript"],
      );
      const compiledTemplate = compileTemplate({
        source: descriptor.template.content,
        filename,
        id: scopeId,
        scoped: hasScoped,
        compilerOptions: {
          bindingMetadata: compiledScript.bindings,
        },
      });
      if (compiledTemplate.errors.length > 0) {
        throw compiledTemplate.errors[0];
      }
      tsSource = [
        rewritten,
        compiledTemplate.code,
        "__sfc_main__.render = render;",
        hasScoped ? `__sfc_main__.__scopeId = "data-v-${scopeId}";` : "",
        "export default __sfc_main__;",
      ].join("\n");
    }
  } else if (descriptor.template) {
    const compiledTemplate = compileTemplate({
      source: descriptor.template.content,
      filename,
      id: scopeId,
      scoped: hasScoped,
    });
    if (compiledTemplate.errors.length > 0) {
      throw compiledTemplate.errors[0];
    }
    tsSource = [
      compiledTemplate.code,
      "const __sfc_main__ = { render };",
      hasScoped ? `__sfc_main__.__scopeId = "data-v-${scopeId}";` : "",
      "export default __sfc_main__;",
    ].join("\n");
  } else {
    tsSource = "export default {};\n";
  }

  const transformed = await transform(tsSource, {
    loader: "ts",
    format: "esm",
    target: "es2022",
    sourcefile: filename,
  });

  return {
    format: "module",
    source: transformed.code,
    shortCircuit: true,
  };
}

import { Window } from "happy-dom";

// 必须在任何 Vue / @vue/runtime-dom / @vue/test-utils 模块导入前求值：
// 绝不覆盖 Node 22 原生 Event / CustomEvent / navigator（node:test 内部 EventTarget 强依赖原生 Event）。
export const sharedWindow = new Window({ url: "http://127.0.0.1:18290/" });
Object.defineProperty(sharedWindow.document, "compatMode", {
  value: "CSS1Compat",
  configurable: true,
});

const SAFE_DOM_CLASS_KEYS = [
  "window",
  "document",
  "location",
  "history",
  "localStorage",
  "sessionStorage",
  "HTMLElement",
  "HTMLDialogElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "HTMLSelectElement",
  "HTMLUListElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Comment",
  "DocumentFragment",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "PointerEvent",
  "MutationObserver",
] as const;

const BOUND_WINDOW_METHODS = [
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "matchMedia",
] as const;

export interface MockFetchCall {
  url: string;
  method: string;
  body: unknown;
}

export const domFetchState: {
  calls: MockFetchCall[];
  customHandler: ((url: string, method: string, body: unknown) => unknown | Promise<unknown>) | null;
} = {
  calls: [],
  customHandler: null,
};

export const domMockFetch = async (
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> => {
  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = rawUrl.startsWith("http")
    ? new URL(rawUrl).pathname + new URL(rawUrl).search
    : rawUrl;
  const method = (init?.method || "GET").toUpperCase();
  let parsedBody: unknown = undefined;
  if (typeof init?.body === "string" && init.body.trim()) {
    try {
      parsedBody = JSON.parse(init.body);
    } catch {
      parsedBody = init.body;
    }
  }
  domFetchState.calls.push({ url, method, body: parsedBody });

  if (domFetchState.customHandler) {
    const result = await domFetchState.customHandler(url, method, parsedBody);
    if (result instanceof Response) return result;
    if (result && typeof result === "object" && "__status" in (result as Record<string, unknown>)) {
      const wrapped = result as { __status: number; payload: unknown };
      return new Response(JSON.stringify(wrapped.payload), {
        status: wrapped.__status,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (result !== undefined) {
      return new Response(JSON.stringify(result), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  if (url.startsWith("/api/themes")) {
    return new Response(JSON.stringify({ themes: [], stylePacks: [], errors: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.startsWith("/api/system/active-tasks")) {
    return new Response(
      JSON.stringify({ busy: false, runningConversations: [], pendingQueueCount: 0 }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url.startsWith("/api/mailbox")) {
    return new Response(
      JSON.stringify({ items: [], standbySessions: [], cli: {} }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url.startsWith("/api/live/update")) {
    return new Response(
      JSON.stringify({ hasUpdate: false, activityState: "idle", standbyWaiting: false }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url.startsWith("/api/plugins")) {
    return new Response(JSON.stringify({ plugins: [], errors: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.includes("/models")) {
    return new Response(
      JSON.stringify({
        catalog: {
          source: "alpha",
          sourceMethod: "builtin",
          models: [],
          updatedAt: new Date().toISOString(),
        },
        refreshing: false,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url === "/api/sources" || url.startsWith("/api/sources?")) {
    return new Response(JSON.stringify({ sources: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.startsWith("/api/sources/") && url.includes("/conversations")) {
    return new Response(
      JSON.stringify({
        archiveDir: "/tmp/isolated",
        source: "alpha",
        items: [],
        totals: { conversations: 0, turns: 0, tokens: 0, thoughtTokens: 0, groundingReplies: 0 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  if (url.startsWith("/api/clients/status")) {
    return new Response(JSON.stringify({ clients: {} }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

export function installDomGlobals(win: Window = sharedWindow) {
  const g = globalThis as Record<string, unknown>;
  for (const key of SAFE_DOM_CLASS_KEYS) {
    const val = (win as unknown as Record<string, unknown>)[key];
    if (val !== undefined) {
      Object.defineProperty(g, key, {
        value: key === "window" ? win : val,
        configurable: true,
        writable: true,
      });
    }
  }
  for (const methodName of BOUND_WINDOW_METHODS) {
    const fn = (win as unknown as Record<string, unknown>)[methodName];
    if (typeof fn === "function") {
      Object.defineProperty(g, methodName, {
        value: (fn as (...args: unknown[]) => unknown).bind(win),
        configurable: true,
        writable: true,
      });
    }
  }

  if (!g.ResizeObserver) {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    g.ResizeObserver = MockResizeObserver;
    (win as unknown as Record<string, unknown>).ResizeObserver = MockResizeObserver;
  }
  if (!g.IntersectionObserver) {
    class MockIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    g.IntersectionObserver = MockIntersectionObserver;
    (win as unknown as Record<string, unknown>).IntersectionObserver = MockIntersectionObserver;
  }

  const dialogProto = (win as unknown as { HTMLDialogElement?: { prototype: HTMLDialogElement } })
    .HTMLDialogElement?.prototype;
  if (dialogProto) {
    dialogProto.showModal = function showModalPolyfill(this: HTMLDialogElement) {
      this.setAttribute("open", "");
      Object.defineProperty(this, "open", { value: true, configurable: true, writable: true });
    };
    dialogProto.close = function closePolyfill(this: HTMLDialogElement) {
      this.removeAttribute("open");
      Object.defineProperty(this, "open", { value: false, configurable: true, writable: true });
      this.dispatchEvent(new win.Event("close") as unknown as Event);
    };
  }

  // 规避 happy-dom CSS 属性选择器解析器在带引号属性值上的正则灾难性回溯：对常见 tag.cls[attr="val"] / tag[attr] 走 O(N) 直查
  const SIMPLE_ATTR_RE =
    /^([a-zA-Z0-9_-]+)?((?:\.[a-zA-Z0-9_-]+)*)\[([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]$/;
  const matchFastAttrSelector = (root: ParentNode, selector: string): Element[] | null => {
    const m = SIMPLE_ATTR_RE.exec(selector.trim());
    if (!m) return null;
    const tagUpper = m[1] ? m[1].toUpperCase() : "";
    const reqClasses = m[2] ? m[2].split(".").filter(Boolean) : [];
    const attrName = m[3];
    const hasExpectedVal = m[4] !== undefined || m[5] !== undefined;
    const expectedVal = m[4] ?? m[5] ?? "";
    const out: Element[] = [];
    const stack: Element[] = Array.from(root.children ?? []);
    while (stack.length > 0) {
      const el = stack.shift()!;
      let ok = true;
      if (tagUpper && el.tagName.toUpperCase() !== tagUpper) ok = false;
      if (ok && reqClasses.length > 0) {
        for (const c of reqClasses) {
          if (!el.classList.contains(c)) {
            ok = false;
            break;
          }
        }
      }
      if (ok) {
        if (!hasExpectedVal) {
          ok = el.hasAttribute(attrName);
        } else {
          ok = el.getAttribute(attrName) === expectedVal;
        }
      }
      if (ok) out.push(el);
      if (el.children && el.children.length > 0) {
        stack.unshift(...Array.from(el.children));
      }
    }
    return out;
  };

  for (const proto of [
    (win as unknown as { Element?: { prototype: Element } }).Element?.prototype,
    (win as unknown as { Document?: { prototype: Document } }).Document?.prototype,
    (win as unknown as { DocumentFragment?: { prototype: DocumentFragment } }).DocumentFragment?.prototype,
  ]) {
    if (!proto || (proto as unknown as { __fastAttrPatched?: boolean }).__fastAttrPatched) continue;
    const origQS = proto.querySelector;
    const origQSA = proto.querySelectorAll;
    proto.querySelector = function fastQuerySelector(this: ParentNode, selector: string) {
      if (typeof selector === "string" && selector.includes("[")) {
        const fast = matchFastAttrSelector(this, selector);
        if (fast) return fast[0] ?? null;
      }
      return origQS.call(this, selector);
    } as typeof proto.querySelector;
    proto.querySelectorAll = function fastQuerySelectorAll(this: ParentNode, selector: string) {
      if (typeof selector === "string" && selector.includes("[")) {
        const fast = matchFastAttrSelector(this, selector);
        if (fast) return fast as unknown as NodeListOf<Element>;
      }
      return origQSA.call(this, selector);
    } as typeof proto.querySelectorAll;
    Object.defineProperty(proto, "__fastAttrPatched", { value: true });
  }

  Object.defineProperty(g, "fetch", {
    value: domMockFetch,
    configurable: true,
    writable: true,
  });
}

installDomGlobals(sharedWindow);

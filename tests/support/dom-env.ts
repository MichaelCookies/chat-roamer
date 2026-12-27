import {
  domFetchState,
  domMockFetch,
  installDomGlobals,
  sharedWindow,
  type MockFetchCall,
} from "./dom-globals";
import { defineComponent } from "vue";
import { config } from "@vue/test-utils";
import type { Window } from "happy-dom";

export type { MockFetchCall };

const PassthroughTransition = defineComponent({
  name: "PassthroughTransition",
  inheritAttrs: false,
  setup(_props, { slots }) {
    return () => slots.default?.() ?? null;
  },
});

// happy-dom 无真实 CSS 过渡帧时钟（不会触发 transitionend），统一无损透传 Transition 插槽以同步完成 out-in 面板切换
config.global.stubs = {
  ...config.global.stubs,
  transition: PassthroughTransition,
  Transition: PassthroughTransition,
  "transition-group": PassthroughTransition,
  TransitionGroup: PassthroughTransition,
};

export interface DomTestHarness {
  window: Window;
  fetchCalls: MockFetchCall[];
  setFetchHandler: (
    handler: (url: string, method: string, body: unknown) => unknown | Promise<unknown>,
  ) => void;
  cleanup: () => void;
}

export function setupDomTestEnv(): DomTestHarness {
  installDomGlobals(sharedWindow);
  sharedWindow.document.body.innerHTML = "";
  sharedWindow.localStorage.clear();
  sharedWindow.sessionStorage.clear();
  domFetchState.calls = [];
  domFetchState.customHandler = null;
  const fetchCalls = domFetchState.calls;

  Object.defineProperty(globalThis as Record<string, unknown>, "fetch", {
    value: domMockFetch,
    configurable: true,
    writable: true,
  });

  return {
    window: sharedWindow,
    fetchCalls,
    setFetchHandler(handler) {
      domFetchState.customHandler = handler;
    },
    cleanup() {
      domFetchState.customHandler = null;
      sharedWindow.document.body.innerHTML = "";
    },
  };
}

export async function closeSharedDomWindow(): Promise<void> {
  try {
    await sharedWindow.happyDOM.abort();
    await sharedWindow.happyDOM.close();
  } catch {
    // ignore
  }
}

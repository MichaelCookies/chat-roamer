import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { routerKey } from "vue-router";
import type { SourceChannelManifest, SourcePluginSummary } from "../../shared/types";
import { useSourcesStore } from "../../src/stores/sources";
import CreateConversationDialog from "../../src/components/CreateConversationDialog.vue";

after(closeSharedDomWindow);

function channel(id: string, native = false): SourceChannelManifest {
  return {
    id, label: id, kind: native ? "desktop" : "cli", ...(native ? { createTransport: "stdio-rpc" as const } : {}),
    supportsCreate: true, supportsResume: false, supportsScratchWorkspace: true,
    supportsModelSelection: false, supportsEffortSelection: false,
  };
}

async function openDialog(t: TestContext, channels?: SourceChannelManifest[]) {
  const env = setupDomTestEnv();
  const sources = useSourcesStore();
  const previous = { plugins: sources.state.plugins, statusLoaded: sources.state.statusLoaded };
  const plugin: SourcePluginSummary = {
    id: "sample", name: "Sample", title: "样本", description: "样本插件", icon: "", enabled: true,
    rootDir: "/sample", defaultDirHint: "", dirExists: true,
    capabilities: { supportsCreateConversation: true, supportsScratchWorkspace: true, channelInterop: "shared", channels },
  };
  sources.state.plugins = [plugin];
  sources.state.statusLoaded = true;
  const endpoint = "/api/mailbox/create-conversation";
  env.setFetchHandler(url => url === endpoint ? { conversationId: "new-id" } : undefined);
  const dialog = mount(CreateConversationDialog, {
    props: { open: false, initialSourceId: plugin.id, initialPrompt: "首轮", initialWorkspaceMode: "scratch" },
    global: {
      provide: { [routerKey as symbol]: { push() {} } },
      stubs: {
        UiDialog: { template: "<section><slot /></section>" }, UiAvatar: true, UiFlyout: true,
        ModelConfigPicker: true, WorkspaceCwdPicker: true, MessagePreviewDialog: true, ReferencePickerDialog: true,
      },
    },
  });
  t.after(() => { dialog.unmount(); Object.assign(sources.state, previous); env.cleanup(); });
  await dialog.setProps({ open: true });
  await flushPromises();
  return {
    dialog, sources,
    radios: () => dialog.findAll('[aria-label="选择对话通道"] [role="radio"]'),
    async submit() {
      await dialog.get('button[data-ui-slot="leading"]').trigger("click");
      await flushPromises();
      return env.fetchCalls.filter(f => f.url === endpoint).map(f => f.body);
    },
  };
}

test("共享历史的插件也能独立选择创建通道；只记住本插件的选择", async t => {
  const { dialog, radios, submit } = await openDialog(t, [channel("interactive", true), channel("batch")]);
  assert.equal(radios().length, 2);
  assert.equal(radios()[0].attributes("aria-checked"), "true");
  const input = { targetSource: "sample", content: "首轮", workspaceMode: "scratch" };
  assert.deepEqual(await submit(), [{ ...input, createChannelId: "interactive" }]);
  await radios()[1].trigger("click");
  await dialog.setProps({ open: false });
  await dialog.setProps({ open: true });
  assert.equal(radios()[1].attributes("aria-checked"), "true");
  assert.deepEqual((await submit()).at(-1), { ...input, createChannelId: "batch" });
});

test("插件未声明通道时不增加选择器，也不改旧版请求", async t => {
  const { radios, submit } = await openDialog(t);
  assert.equal(radios().length, 0);
  assert.deepEqual(await submit(), [{ targetSource: "sample", content: "首轮", workspaceMode: "scratch" }]);
});

test("对话框打开后所选通道失效，不把首轮内容改发到剩余通道或其他插件", async t => {
  const { sources, submit } = await openDialog(t, [channel("interactive", true), channel("batch")]);
  const source = sources.state.plugins[0];
  source.capabilities.channels = [channel("batch")];
  await nextTick();
  assert.deepEqual(await submit(), []);
  sources.state.plugins = [{ ...source, id: "other", capabilities: { ...source.capabilities, channels: [channel("interactive", true)] } }];
  await nextTick();
  assert.deepEqual(await submit(), []);
});

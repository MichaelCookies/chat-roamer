import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import ReaderPage from "../../src/pages/ReaderPage.vue";
import { useSourcesStore } from "../../src/stores/sources";
import { withExcerpts } from "../../src/composables/useReaderSelection";
import type { SourcePluginSummary } from "../../shared/types";

after(closeSharedDomWindow);

async function reader(t: TestContext, id: string, running = false) {
  const env = setupDomTestEnv();
  const sources = useSourcesStore();
  const prior = { plugins: sources.state.plugins, statusLoaded: sources.state.statusLoaded, mailboxView: sources.state.mailboxView };
  const plugin = (name: string): SourcePluginSummary => ({
    id: name, name, title: name, icon: "", description: "测试", rootDir: "/empty", defaultDirHint: "", dirExists: true,
    enabled: true, capabilities: { supportsCollaboration: true, supportsCreateConversation: true,
      supportsScratchWorkspace: true, supportsWorkspaceCwd: true, wakeableChannels: ["cli"] },
  });
  sources.state.plugins = [plugin("alpha"), plugin("beta")];
  sources.state.statusLoaded = true;
  const path = `/api/sources/alpha/conversations/`;
  let fail = false;
  env.setFetchHandler((url, method) => {
    if (url === "/api/mailbox") return { items: [], cli: { alpha: true }, standbySessions: [] };
    if (url === "/api/mailbox/enqueue-and-run" && fail) return { __status: 400, payload: { error: "测试被拒绝" } };
    if (url === "/api/mailbox/create-conversation") return { conversationId: "created" };
    if (url.startsWith(path) && method === "GET") return {
      id: url.slice(path.length), source: "alpha", title: "不应随选段外发的标题", updatedAt: "2026-10-01T10:00:00Z",
      clientChannel: "cli", activityState: running ? "writing" : "idle", cwd: "/project", model: "any",
      stats: { turnCount: 2, userMessageCount: 2, modelMessageCount: 2, totalTokens: 0 },
      meta: { starred: false, tags: [], note: "" }, systemInstruction: "", environmentInfo: [], citations: [], pendingInputs: [],
      messages: [
        { id:"u1", role:"user", turnNumber:1, text:"原始提问" },
        { id:"a1", role:"model", turnNumber:1, text:"第一轮正文" },
        { id:"u2", role:"user", turnNumber:2, text:"第二轮提问" },
        { id:"a2", role:"model", turnNumber:2, text:"不要外发 **只选这句** 其他内容", thought:{ text:"思考摘要", tokenCount:3, steps:[] } },
      ],
    };
  });
  const router = createRouter({ history:createMemoryHistory(), routes:[{path:"/read/:sourceId/:id",component:ReaderPage}] });
  await router.push(`/read/alpha/${id}`);
  await router.isReady();
  const page = mount(ReaderPage, { attachTo: document.body, global: {
    plugins: [router], stubs: {
      UiDialog: {props:["open"],template:'<section v-if="open" class="test-dialog"><slot name="title"/><slot/></section>'},
      UiAvatar:true, UiFlyout:true, ReaderHeaderCard:true, ReaderTurnOutline:true, ModelConfigPicker:true,
      ReaderStreamTailTasks:true, WorkspaceCwdPicker:true, ReferencePickerDialog:true,
      AutoCollabDialog:true, SelectiveExportDialog:true, RunSettingsDialog:true, RenameDialog:true,
    },
  } });
  t.after(() => { page.unmount(); document.getSelection()?.removeAllRanges(); Object.assign(sources.state,prior); env.cleanup(); });
  await flushPromises();
  async function select(selector: string, endSelector?: string) {
    const range = document.createRange();
    const node = page.get(selector).element;
    range.selectNodeContents(node);
    if (endSelector) range.setEndAfter(page.get(endSelector).element.firstChild!);
    const selection = document.getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new window.Event("selectionchange"));
    await nextTick();
  }
  const quote = () => select("#turn-a2 [data-reader-body] strong");
  const dock = () => page.get(".reader-composer-trigger");
  const clickDock = async () => { await dock().trigger("mousedown"); await dock().trigger("click"); await flushPromises(); };
  const posts = () => env.fetchCalls.filter(f => f.method === "POST" && f.url.startsWith("/api/mailbox/"));
  return {page, router, quote, select, dock, clickDock, posts, reject: (value:boolean) => {fail = value;}};
}

test("阅读页：选段追问不覆盖草稿，跨消息可分别追加、预览和移除，发送失败保留，成功后清空", async t => {
  const { page, quote, select, clickDock, dock, posts, reject } = await reader(t,"ask");
  await clickDock();
  const input = () => page.get(".reader-composer-popover textarea");
  await input().setValue("为什么？");
  await quote();
  assert.equal(dock().text(), "引用追问");
  await clickDock();
  assert.equal((input().element as HTMLTextAreaElement).value, "为什么？");
  await select("#turn-u1 [data-reader-body]");
  await clickDock();
  const chips = () => page.findAll('.reader-composer-popover [aria-label="移除选段"]');
  assert.equal(chips().length,2);
  await chips()[1].trigger("click");
  const send = () => page.get(".reader-composer-bottom .ui-btn--filled").trigger("click");
  assert.equal(posts().length,0);
  reject(true); await send(); await flushPromises();
  assert.equal(chips().length,1);
  assert.equal((input().element as HTMLTextAreaElement).value,"为什么？");
  reject(false); await send(); await flushPromises();
  assert.equal(posts().length,2);
  const last = posts()[1];
  assert.equal(last.url,"/api/mailbox/enqueue-and-run");
  const body = last.body as Record<string,unknown>;
  assert.equal(body.content,"引用第 2 轮回复：\n> 只选这句\n\n为什么？");
  assert.equal(body.references,undefined);
  await clickDock(); assert.equal(chips().length,0);
});

test("选段跨助手新建：仅提交选段和问题，不暗带原对话索引、标题及未选中的文字", async t => {
  const { page, quote, posts } = await reader(t,"create");
  await quote();
  const button = page.get(".reader-dock-quote-btn");
  assert.equal(button.text(),"用选段新建对话");
  await button.trigger("click"); await flushPromises();
  const dialog = page.get(".test-dialog");
  assert.ok(dialog.text().includes("只选这句"));
  assert.equal(dialog.find('[aria-label="移除参考"]').exists(),false);
  await dialog.findAll("button").find(b=>b.text()==="beta")!.trigger("click");
  await dialog.get("textarea").setValue("你怎么看？");
  await dialog.findAll("button").find(b=>b.text()==="查看完整预览")!.trigger("click");
  const expected="引用第 2 轮回复：\n> 只选这句\n\n你怎么看？";
  assert.equal(page.get(".msg-preview-pre").element.textContent,expected);
  await dialog.get('button[data-ui-slot="leading"]').trigger("click"); await flushPromises();
  const sent = posts().find(f => f.url.endsWith("create-conversation"))!.body as Record<string,unknown>;
  assert.equal(sent.targetSource,"beta"); assert.equal(sent.content,expected); assert.equal(sent.references,undefined);
  assert.doesNotMatch(JSON.stringify(sent),/不应随选段|不要外发|其他内容/);
});

test("跨卡片选区不隐式附带整轮；清空选区后恢复原来的整轮引用",async t=>{
  const {page,select,posts}=await reader(t,"range");
  await select("#turn-u1 [data-reader-body]", "#turn-a1 [data-reader-body]");
  await page.get(".reader-dock-quote-btn").trigger("click");
  assert.equal(page.find(".test-dialog").exists(),false);
  assert.equal(posts().length,0);
  document.getSelection()!.removeAllRanges(); document.dispatchEvent(new window.Event("selectionchange"));await nextTick();
  await page.get(".reader-dock-quote-btn").trigger("click");await flushPromises();
  assert.equal(page.findAll('.test-dialog [aria-label="移除参考"]').length,1);
  assert.equal(page.findAll('.test-dialog [aria-label="移除选段"]').length,0);
});

test("运行中引用仍走原有排队路径，不伪装成运行中打断",async t=>{
  const {page,quote,clickDock,dock,posts}=await reader(t,"queue",true);
  await quote();
  assert.equal(dock().text(), "引用并排队");
  await clickDock();
  await page.get(".reader-composer-popover textarea").setValue("说明一下");
  await page.get(".reader-composer-bottom .ui-btn--filled").trigger("click");await flushPromises();
  assert.equal(posts()[0].url,"/api/mailbox/enqueue");
  assert.equal((posts()[0].body as Record<string,unknown>).deliveryMode,"wake_on_stop");
  assert.equal((posts()[0].body as Record<string,unknown>).content,"引用第 2 轮回复：\n> 只选这句\n\n说明一下");
});

test("多行引用逐行标识，保留代码缩进；没有选段时不改变正文",()=>{
  assert.equal(withExcerpts("  问题  "),"问题");
  assert.equal(withExcerpts("提问",[{role:"user",turn:1,text:"  x\n\n第二行"}]),"引用第 1 轮提问：\n>   x\n> \n> 第二行\n\n提问");
});

test("选段只属于当前会话，切换后不带到另一条对话；选中标题不会算作正文", async t => {
  const { page, router, quote, select, clickDock, dock, posts } = await reader(t, "first");
  await select("#turn-u1 .chat-turn-head");
  assert.equal(dock().text(), "继续提问");
  await quote();
  await clickDock();
  assert.equal(page.findAll('[aria-label="移除选段"]').length, 1);
  await router.push("/read/alpha/second");
  await flushPromises();
  await clickDock();
  assert.equal(page.findAll('[aria-label="移除选段"]').length, 0);
  assert.equal(posts().length, 0);
});

test("移除新建对话中的选段后只提交自己的问题，不回落到整轮索引", async t => {
  const { page, quote, posts } = await reader(t, "removed");
  await quote();
  await page.get(".reader-dock-quote-btn").trigger("click");
  await flushPromises();
  const dialog = page.get(".test-dialog");
  await dialog.get("textarea").setValue("只发这句");
  await dialog.get('[aria-label="移除选段"]').trigger("click");
  await dialog.get('button[data-ui-slot="leading"]').trigger("click");
  await flushPromises();
  const [post] = posts();
  assert.equal(post.url, "/api/mailbox/create-conversation");
  const body = post.body as Record<string, unknown>;
  assert.equal(body.content, "只发这句");
  assert.equal(body.references, undefined);
});

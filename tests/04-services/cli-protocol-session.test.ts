import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { PluginInstaller } from "../../core/plugin-installer";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { CollabTaskService } from "../../server/services/collab-task-service";

// 真正经过 Worker、受管进程和信箱，只有协议对端是合成的，不依赖本机助手、账号或模型。
function fixture(t: TestContext, scenario: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-protocol-"));
  const cwd = path.join(root, "中文 工程");
  fs.mkdirSync(cwd);
  const builtinDir = path.join(root, "builtin");
  const commandKey = "mock-roamer-protocol";
  fs.mkdirSync(builtinDir);
  if (scenario !== "sample") {
    const dir = path.join(builtinDir, "codex");
    fs.cpSync(path.resolve("dist/plugins/codex"), dir, { recursive: true });
    const file = path.join(dir, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    manifest.cli = { commandKey };
    fs.writeFileSync(file, JSON.stringify(manifest));
  }
  const cmd = path.join(root, commandKey);
  const script = process.platform === "win32" ? path.join(root, "fake.cjs") : cmd;
  fs.writeFileSync(script, `#!${process.execPath}
    const fs = require('node:fs');
    const scenario = ${JSON.stringify(scenario)};
    const log = data => fs.appendFileSync('frames.jsonl', JSON.stringify(data) + '\\n');
    const send = frame => console.log(JSON.stringify(frame));
    const finish = (status, threadId = 'thread-A', id = 'turn-A') => send({method:'turn/completed',
      params:{ threadId, turn:{ id, status, error:status === 'failed' ? {message:'failed token=redact-me'} : null } }});
    log({args:process.argv.slice(2)});
    if (process.argv[2] !== (scenario === 'sample' ? 'listen' : 'app-server')) process.exit(2);
    const input = require('node:readline').createInterface({ input:process.stdin });
    let timer;
    input.on('line', line => {
      const msg = JSON.parse(line);
      log(msg);
      const reply = result => send({id:msg.id, result});
      switch(msg.method) {
        case 'notebook/open':
          reply({ notebook:'notebook-1' });
          return send({method:'notebook/saved',params:{name:'notebook-1'}});
        case 'initialize':
          if (scenario === 'unsupported') return send({id:msg.id,error:{message:'not supported'}});
          return reply({userAgent:'fake'});
        case 'initialized': return;
        case 'thread/start':
          send({id:msg.id + 100, result:{thread:{id:'stale'}}});
          return reply({thread:{id:'thread-A'}});
        case 'turn/start':
          if (scenario === 'early') finish('completed');
          reply({turn:{id:'turn-A',status:'inProgress'}});
          finish('completed','thread-B');
          finish('completed','thread-A','turn-B');
          if (scenario === 'eof') return input.close(), process.stdin.destroy();
          if (scenario === 'approval') return send({id:77,method:'item/commandExecution/requestApproval',params:{}});
          if (scenario === 'failed') return finish('failed');
          if (scenario === 'bad-exit') { process.exitCode=2; return finish('completed'); }
          if (scenario === 'release') timer = setInterval(() => {
            if (fs.existsSync('release')) { clearInterval(timer); finish('completed'); }
          }, 15);
          return;
        case 'turn/interrupt': reply({}); finish('interrupted'); return;
      }
    });
    input.on('close', () => { clearInterval(timer); log({closed:true}); });
  `, { mode: 0o700 });
  if (process.platform === "win32") fs.writeFileSync(`${cmd}.cmd`, '@node "%~dp0\\fake.cjs" %*\r\n');
  const previous = process.env.PATH;
  process.env.PATH = root;
  const registry = new SourcePluginRegistry([], { builtinDir, dataDir: root, env: { CODEX_HOME: root } });
  const service = new CollabTaskService({ registry, getCliTimeouts: () => ({
    idleTimeoutMs: scenario === "idle" ? 1200 : 8000,
    hardTimeoutMs: scenario === "hard_cap" ? 1500 : 12_000,
  }) });
  t.after(async () => {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
    await service.shutdown();
    await service.mailbox.drainExecutions();
    registry.pluginHost.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const input = {
    targetSource: "codex", createChannelId: "app-server", targetCwd: cwd,
    targetModel: "fixture-model", targetEffort: "medium", targetServiceTier: "priority",
    content: "中文首轮\n" + "长提示".repeat(2000),
    references: [{ source: "codex", conversationId: "ref-1", title: "跨会话引用", turns: [1, 3] }],
  };
  const frames = () => fs.readFileSync(path.join(cwd, "frames.jsonl"), "utf8").trim().split("\n").map(s => JSON.parse(s));
  const settle = async () => {
    await service.mailbox.drainExecutions();
    assert.equal(service.getRunningTaskCount(), 0);
    const items = await service.mailbox.list();
    assert.equal(items.length, 1);
    assert.equal(frames().filter(f => f.args).length, 1, "不能改用另一通道重复发送");
    return items[0];
  };
  return { service, input, frames, settle, root, commandKey };
}

test("交互新建：收到 ID 仍在运行，只有同会话同轮次完成且进程释放后才交付", async t => {
  const { service, input, frames, settle } = fixture(t, "release");
  const { item, conversationId } = await service.createConversation(input, "web");
  assert.equal(conversationId, "thread-A");
  assert.equal(item.executionPhase, "running_turn");
  assert.equal(item.targetClientChannel, "desktop");
  assert.equal(service.isTaskRunning(item.id), true);
  const [spawn, init, ready, open, start] = frames();
  assert.deepEqual(spawn.args, ["app-server", "--listen", "stdio://"]);
  assert.deepEqual([init.method, ready.method, open.method, start.method], ["initialize", "initialized", "thread/start", "turn/start"]);
  assert.equal(ready.id, undefined);
  assert.deepEqual(open.params, { cwd: input.targetCwd, model: input.targetModel, serviceTier: input.targetServiceTier });
  assert.equal(start.params.threadId, conversationId);
  assert.equal(start.params.effort, input.targetEffort);
  assert.equal(start.params.input.length, 1);
  const text = start.params.input[0].text;
  assert.ok(text.includes(input.content) && text.includes("ref-1") && text.includes(item.chainId));
  assert.equal((await service.mailbox.list())[0].status, "running");
  fs.writeFileSync(path.join(input.targetCwd, "release"), "");
  assert.equal((await settle()).status, "delivered");
  assert.equal(frames().at(-1).closed, true);
});

test("握手不受支持时不创建另一份会话，也不回退到 exec", async t => {
  const { service, input, frames, settle } = fixture(t, "unsupported");
  await assert.rejects(service.createConversation(input, "web"), /not supported/);
  const mail = await settle();
  assert.equal(mail.status, "needs_review");
  assert.equal(mail.targetConversationId, undefined);
  assert.deepEqual(frames().filter(f => f.method).map(f => f.method), ["initialize"]);
});

for (const scenario of ["early", "eof", "failed", "bad-exit", "cancel", "approval", "idle", "hard_cap", "revoke"]) {
  test(`交互首轮结算：${scenario}`, async t => {
    const { service, input, frames, settle } = fixture(t, scenario);
    const { item } = await service.createConversation(input, "web");
    if (scenario === "cancel") assert.equal(service.abortRunningTask(item.id), true);
    if (scenario === "revoke") service.registry.pluginHost.setPermission("codex", "spawn_cli", false);
    const mail = await settle();
    assert.equal(mail.targetConversationId, "thread-A");
    assert.equal(mail.status, scenario === "early" ? "delivered" : scenario === "cancel" ? "cancelled" : "needs_review");
    if (scenario === "failed") {
      assert.match(mail.lastError!, /failed/);
      assert.doesNotMatch(mail.lastError!, /redact-me/);
    }
    if (scenario === "eof") assert.match(mail.lastError!, /确认完成前退出/);
    if (scenario === "bad-exit") assert.match(mail.lastError!, /未正常退出/);
    if (scenario === "idle" || scenario === "hard_cap") assert.equal(mail.timeoutKind, scenario);
    if (scenario === "approval") {
      const response = frames().find(f => f.id === 77);
      assert.equal(response.error.code, -32601);
      assert.equal(response.result, undefined);
    }
    if (["cancel", "revoke", "approval", "idle", "hard_cap"].includes(scenario)) {
      assert.deepEqual(frames().filter(f => f.method === "turn/interrupt").map(f => f.params), [
        { threadId: "thread-A", turnId: "turn-A" },
      ]);
    }
  });
}

test("空宿主安装陌生插件：授权后可用一步握手和自定义终态完成新建", async t => {
  const { root, commandKey, service, input, frames, settle } = fixture(t, "sample");
  const pkg = path.join(root, "notebook");
  fs.mkdirSync(pkg);
  fs.writeFileSync(path.join(pkg, "manifest.json"), JSON.stringify({
    schemaVersion: 1, id: "notebook", kind: "source", name: "Notebook", title: "笔记", description: "测试样包",
    version: "1.0.0", main: "main.js", icon: "icon.svg", permissions: ["spawn_cli"], cli: { commandKey },
    sourceCapabilities: {
      supportsCollaboration: true, supportsCreateConversation: true,
      channels: [{
        id: "notebook-sync", label: "同步", kind: "ide", createTransport: "stdio-rpc", supportsCreate: true,
        supportsModelSelection: false, supportsEffortSelection: false, supportsResume: false, supportsScratchWorkspace: false,
      }],
    },
  }));
  fs.writeFileSync(path.join(pkg, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>');
  fs.writeFileSync(path.join(pkg, "main.js"), `
    exports.buildNativeCreatePlan = (ctx, input) => ({
      commandKey: ctx.manifest.cli.commandKey, args: ['listen'], completionMethod: 'notebook/saved',
      first: {kind:'request', state:null, call:{method:'notebook/open', params:{body:input.text,channel:input.channelId}}}
    });
    exports.advanceProtocol = (_, state, result) => !state
      ? {kind:'wait',conversationId:result.notebook,state:result.notebook,interrupt:{method:'notebook/stop',params:{}}}
      : {kind:result.name === state ? 'complete' : 'ignore'};
  `);
  const { registry } = service;
  assert.equal(registry.listPlugins().length, 0);
  new PluginInstaller(registry.pluginHost).installLocal(pkg);
  const request = { targetSource: "notebook", targetCwd: input.targetCwd, content: "测试正文", createChannelId: "notebook-sync" };
  await assert.rejects(service.createConversation(request, "web"));
  registry.updatePackage("notebook", { enabled: true, grantedPermissions: { spawn_cli: true } });
  await assert.rejects(service.createConversation({ ...request, targetEffort: "high" }, "web"), /不支持指定的模型参数/);
  const { conversationId } = await service.createConversation(request, "web");
  assert.equal(conversationId, "notebook-1");
  const item = await settle();
  assert.equal(item.status, "delivered");
  assert.equal(item.targetClientChannel, undefined, "不要把其他客户端都当作 CLI");
  const [spawn, open, end] = frames();
  assert.deepEqual(spawn.args, ["listen"]);
  assert.equal(open.method, "notebook/open");
  assert.equal(open.params.channel, request.createChannelId);
  assert.match(open.params.body, /测试正文/);
  assert.equal(end.closed, true);
});

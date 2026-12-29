import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { SourceConfigStore } from "../../server/source-config";
import { LocalMetaStore } from "../../server/meta-store";
import { McpConfigStore } from "../../server/services/mcp-config";
import { McpGateway } from "../../server/mcp/gateway";
import { createArchiveHttpServerWithContext } from "../../server/index";
import { MailboxEngine as ContextMailbox } from "../../core/mailbox-engine";

function createTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("McpConfigStore allowAutoWake 默认关闭并支持持久化，McpGateway 按开关执行空闲自动唤醒与 hop 上限拦截", async (t) => {
  const dir = createTempDir(t, "archive-autowake-");
  const codexHome = path.join(dir, "codex");
  const cfgPath = path.join(dir, "mcp.json");
  const store = new McpConfigStore(cfgPath);
  assert.equal(store.getConfig().allowAutoWake, false);

  const enabledCfg = await store.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: ["codex"],
  });
  assert.equal(enabledCfg.allowAutoWake, true);
  assert.equal(new McpConfigStore(cfgPath).getConfig().allowAutoWake, true);

  const idleConvId = "01a26daa-c495-7c61-9ac2-d790ad8c089c";
  const missingConvId = "01a26daa-c495-7c61-9ac2-d790ad8c0000";
  const rolloutDir = path.join(codexHome, "sessions", "2026", "12", "14");
  fs.mkdirSync(rolloutDir, { recursive: true });
  fs.writeFileSync(
    path.join(rolloutDir, `rollout-2026-12-14T00-00-00-${idleConvId}.jsonl`),
    [
      JSON.stringify({ timestamp: "2026-12-14T00:00:00Z", type: "session_meta", payload: { id: idleConvId, cwd: dir } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:01Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "hi" }] } } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:02Z", type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "text", text: "done" }] } } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:03Z", type: "event_msg", payload: { type: "task_complete" } }),
    ].join("\n"),
    "utf-8",
  );

  const registry = new SourcePluginRegistry([], {
    env: { CODEX_HOME: codexHome, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir, registry.pluginHost);
  const wokeIds: string[] = [];
  let releaseWake!: () => void;
  const wakeDone = new Promise<void>((resolve) => {
    releaseWake = resolve;
  });

  const gateway = new McpGateway({
    mailbox,
    registry,
    configStore: store,
    canWakeSource: (s) => s === "codex",
    wakeRunner: async (mail) => {
      wokeIds.push(mail.id);
      await wakeDone;
    },
  });

  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: store,
    mcpGateway: gateway,
    serveStatic: false,
    dataDir: dir,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function callTool(name: string, args: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    return json.result;
  }

  // 1. allowAutoWake = false 时仅入队
  await store.updateConfig({ allowAutoWake: false });
  const queuedRes = await callTool("roamer_ask", {
    source: "codex",
    conversationId: "01a26daa-c495-7c61-9ac2-d790ad8c089c",
    prompt: "仅排队消息",
    waitSec: 0,
  });
  const queuedData = JSON.parse(queuedRes.content[0].text) as {
    taskId: string;
    status: string;
    autoWoke: boolean;
  };
  assert.equal(queuedData.status, "queued");
  assert.equal(queuedData.autoWoke, false);
  assert.equal(wokeIds.length, 0);

  // 2. 活动探测未知（会话不存在）时绝不能误判为空闲并唤醒
  await store.updateConfig({ allowAutoWake: true });
  const unknownRes = await callTool("roamer_ask", {
    source: "codex",
    conversationId: missingConvId,
    prompt: "未知状态禁止唤醒",
    waitSec: 0,
  });
  const unknownData = JSON.parse(unknownRes.content[0].text) as {
    status: string;
    autoWoke: boolean;
  };
  assert.equal(unknownData.status, "queued");
  assert.equal(unknownData.autoWoke, false);
  assert.equal(wokeIds.length, 0);

  // 3. 明确空闲会话在 allowAutoWake = true 时直接后台唤醒返回 running，结束后转为 delivered
  const wokeRes = await callTool("roamer_ask", {
    source: "codex",
    conversationId: idleConvId,
    prompt: "自动唤醒消息",
    maxHops: 3,
    waitSec: 0,
  });
  const wokeData = JSON.parse(wokeRes.content[0].text) as {
    taskId: string;
    status: string;
    autoWoke: boolean;
  };
  assert.equal(wokeData.status, "running");
  assert.equal(wokeData.autoWoke, true);
  assert.deepEqual(wokeIds, [wokeData.taskId]);

  releaseWake();
  await new Promise((r) => setTimeout(r, 40));
  const afterWake = (await mailbox.list()).find((m) => m.id === wokeData.taskId);
  assert.equal(afterWake?.status, "delivered");

  // 4. C6 防回归：达到 maxHops 的 roamer_ask 请求不抛错丢消息，而是平滑暂存为 paused_hop_limit
  const maxHopRes = await callTool("roamer_ask", {
    source: "codex",
    conversationId: idleConvId,
    hopCount: 3,
    maxHops: 3,
    prompt: "超限消息",
    waitSec: 0,
  });
  assert.equal(Boolean(maxHopRes.isError), false);
  const maxHopData = JSON.parse(maxHopRes.content[0].text) as {
    taskId: string;
    status: string;
    hopCount: number;
    maxHops: number;
    hint?: string;
  };
  assert.equal(maxHopData.status, "paused_hop_limit");
  assert.equal(maxHopData.hopCount, 3);
  assert.equal(maxHopData.maxHops, 3);
  await mailbox.cancel(maxHopData.taskId);

  // 5. roamer_standby 超时与实时入队唤醒（先清理步骤 1 仅排队条目）
  await mailbox.cancel(queuedData.taskId);
  const waitTimeoutRes = await callTool("roamer_standby", {
    mode: "wait",
    source: "codex",
    conversationId: idleConvId,
    timeoutSec: 0.08,
  });
  const waitTimeoutData = JSON.parse(waitTimeoutRes.content[0].text) as {
    item: unknown;
    timedOut: boolean;
  };
  assert.equal(waitTimeoutData.item, null);
  assert.equal(waitTimeoutData.timedOut, true);

  await store.updateConfig({ allowAutoWake: false });
  const pendingWaitPromise = callTool("roamer_standby", {
    mode: "wait",
    source: "codex",
    conversationId: idleConvId,
    timeoutSec: 5,
  });
  await new Promise((r) => setTimeout(r, 50));
  await callTool("roamer_ask", {
    source: "codex",
    conversationId: idleConvId,
    prompt: "原地等信测试正文",
    waitSec: 0,
  });
  const arrivedRes = await pendingWaitPromise;
  const arrivedData = JSON.parse(arrivedRes.content[0].text) as {
    item: { content: string } | null;
    formattedText?: string;
    timedOut: boolean;
  };
  assert.equal(arrivedData.timedOut, false);
  assert.equal(arrivedData.item?.content, "原地等信测试正文");
  assert.match(arrivedData.formattedText || "", /原地等信测试正文/);
});

test("自动协作待命：实时追踪等待与宽限期、MCP 双方状态感知、共用链结对与 stop-standby 立即中止", async (t) => {
  const dir = createTempDir(t, "archive-standby-collab-");
  const codexRoot = path.join(dir, "codex");
  const workspaceDir = path.join(dir, "workspace");
  const sessionDir = path.join(codexRoot, "sessions", "2026", "12", "14");
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const standbyId = "01a26daa-c495-7c61-9ac2-d790ad8c1234";
  const masterId = "01a26daa-c495-7c61-9ac2-d790ad8c5678";

  for (const id of [standbyId, masterId]) {
    fs.writeFileSync(
      path.join(sessionDir, `rollout-2026-12-14T00-00-00-${id}.jsonl`),
      [
        JSON.stringify({
          timestamp: "2026-12-14T00:00:00.000Z",
          type: "session_meta",
          payload: { id, cwd: workspaceDir, timestamp: "2026-12-14T00:00:00.000Z" },
        }),
        JSON.stringify({
          timestamp: "2026-12-14T00:00:01.000Z",
          type: "event_msg",
          payload: { type: "user_message", message: "hello" },
        }),
        JSON.stringify({
          timestamp: "2026-12-14T00:00:02.000Z",
          type: "event_msg",
          payload: { type: "task_complete" },
        }),
      ].join("\n"),
      "utf-8",
    );
  }

  const registry = new SourcePluginRegistry([], {
    env: { CODEX_HOME: codexRoot, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const store = new McpConfigStore(dir);
  await store.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: false,
    exposedSources: ["codex"],
    enabledTools: [
      "roamer_read",
      "roamer_ask",
      "roamer_standby",
    ],
  });
  const mailbox = new ContextMailbox(dir, registry.pluginHost);
  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: store,
    serveStatic: false,
    dataDir: dir,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function callTool(name: string, args: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    return JSON.parse(json.result.content[0].text) as Record<string, unknown>;
  }

  // 1. Web 端结对入队共用 chainId + maxHops，且与普通用户消息区分
  const sharedChainId = "11111111-2222-3333-4444-555555555555";
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: standbyId,
      deliveryMode: "wake_on_stop",
      collabKind: "standby",
      chainId: sharedChainId,
      maxHops: 6,
      content: "待命协议正文",
    },
    "web",
  );
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: masterId,
      deliveryMode: "next_prompt",
      collabKind: "pairing",
      chainId: sharedChainId,
      maxHops: 6,
      content: "主控结对名片正文",
    },
    "web",
  );
  const ordinary = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: standbyId,
      deliveryMode: "next_prompt",
      content: "普通手动消息",
    },
    "web",
  );

  // 清空待命方的两条队列消息以便后面验证原地等信
  assert.equal((await mailbox.claim({ targetSource: "codex", targetConversationId: standbyId }, "mcp"))?.content, "待命协议正文");
  assert.equal((await mailbox.claim({ targetSource: "codex", targetConversationId: standbyId }, "mcp"))?.content, "普通手动消息");

  // 2. 启动 roamer_standby 后，实时状态接口与 MCP 双方可读状态均体现 standbyWaiting = true
  const waitPromise = callTool("roamer_standby", {
    mode: "wait",
    source: "codex",
    conversationId: standbyId,
    timeoutSec: 5,
  });
  await new Promise((r) => setTimeout(r, 50));

  const mbRes = await fetch(`${baseUrl}/api/mailbox`, { headers: { Origin: baseUrl } });
  const mbData = (await mbRes.json()) as {
    standbySessions: Array<{ source: string; conversationId?: string; state: string }>;
  };
  assert.equal(mbData.standbySessions.length, 1);
  assert.equal(mbData.standbySessions[0].conversationId, standbyId);
  assert.equal(mbData.standbySessions[0].state, "waiting");

  const liveRes = await fetch(
    `${baseUrl}/api/live/update?source=codex&id=${encodeURIComponent(standbyId)}`,
    { headers: { Origin: baseUrl } },
  );
  const liveData = (await liveRes.json()) as { standbyWaiting?: boolean };
  assert.equal(liveData.standbyWaiting, true);

  const readData = (await callTool("roamer_read", {
    source: "codex",
    conversationId: standbyId,
  })) as {
    collaborationStatus?: {
      activityState: string;
      standbyWaiting: boolean;
      queuedCount: number;
      runningCount: number;
    };
  };
  assert.equal(readData.collaborationStatus?.standbyWaiting, true);
  assert.equal(readData.collaborationStatus?.activityState, "idle");
  assert.equal(readData.collaborationStatus?.queuedCount, 0);

  // 3. 重新入队一条普通消息（用于确认 stop-standby 不误伤普通消息）与停止待命测试
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: standbyId,
      deliveryMode: "next_prompt",
      collabKind: "standby",
      chainId: sharedChainId,
      maxHops: 6,
      content: "待取消待命配置",
    },
    "web",
  );
  // 上面的入队已经被 waitPromise 立刻认领走了，验证返回内容后再启动一次长时间 wait 测试 stop-standby
  const claimedDuringWait = await waitPromise;
  assert.equal((claimedDuringWait.item as { content: string }).content, "待取消待命配置");

  // 4. 验证超时后进入 20s 宽限期（grace）避免轮询闪烁
  const shortTimeout = await callTool("roamer_standby", {
    mode: "wait",
    source: "codex",
    conversationId: standbyId,
    timeoutSec: 0.08,
  });
  assert.equal(shortTimeout.timedOut, true);
  assert.equal(mailbox.listStandbySessions()[0]?.state, "grace");

  // 5. 再挂一次长时间等待，验证发信方 roamer_ask 看到 handedToStandby=true，随后调用 stop-standby 立即释放阻塞等待
  const blockedWait = callTool("roamer_standby", {
    mode: "wait",
    source: "codex",
    conversationId: standbyId,
    timeoutSec: 20,
  });
  await new Promise((r) => setTimeout(r, 50));

  const ordinaryLater = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: masterId,
      deliveryMode: "next_prompt",
      content: "主控普通排队不应被误伤",
    },
    "web",
  );
  assert.equal(ordinary.status, "queued");
  assert.equal(ordinaryLater.status, "queued");

  const stopRes = await fetch(`${baseUrl}/api/mailbox/stop-standby`, {
    method: "POST",
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    body: JSON.stringify({
      targetSource: "codex",
      targetConversationId: standbyId,
      chainId: sharedChainId,
    }),
  });
  const stopJson = (await stopRes.json()) as {
    ok: boolean;
    stoppedWaiters: number;
    cancelledQueued: number;
    standbySessions: unknown[];
  };
  assert.equal(stopJson.ok, true);
  assert.equal(stopJson.stoppedWaiters, 1);
  assert.equal(stopJson.cancelledQueued, 1); // 取消了 masterId 上未消费的 collabKind="pairing"
  assert.equal(stopJson.standbySessions.length, 0);

  const stoppedWaitData = await blockedWait;
  assert.equal(stoppedWaitData.item, null);
  assert.equal(stoppedWaitData.timedOut, false);
  assert.equal(stoppedWaitData.stopped, true);

  // 紧随其后的下一次等待立即收到停止信号拦截（防止客户端缝隙重连）
  const secondStopCatch = await callTool("roamer_standby", {
    mode: "wait",
    source: "codex",
    conversationId: standbyId,
    timeoutSec: 5,
  });
  assert.equal(secondStopCatch.stopped, true);

  // 主控方的普通消息完好保留
  const remaining = await mailbox.list();
  assert.equal(
    remaining.find((m) => m.id === ordinaryLater.id)?.status,
    "queued",
  );

  // 用户主动重新入队新的 standby 协议会清除停止拦截标记，并可正常被主控发信感知到 handedToStandby=true
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: standbyId,
      deliveryMode: "wake_on_stop",
      collabKind: "standby",
      content: "重新开启待命",
    },
    "web",
  );
  assert.equal(
    (await mailbox.claim({ targetSource: "codex", targetConversationId: standbyId }, "mcp"))?.content,
    "重新开启待命",
  );
  const freshWait = callTool("roamer_standby", {
    mode: "wait",
    source: "codex",
    conversationId: standbyId,
    timeoutSec: 5,
  });
  await new Promise((r) => setTimeout(r, 50));
  const enqueuedFromMaster = await callTool("roamer_ask", {
    source: "codex",
    conversationId: standbyId,
    chainId: sharedChainId,
    maxHops: 6,
    prompt: "正式派活任务",
    waitSec: 0,
  });
  assert.equal(enqueuedFromMaster.handedToStandby, true);
  const receivedTask = await freshWait;
  assert.equal((receivedTask.item as { content: string }).content, "正式派活任务");
});

test("单服务内存待命态、停止标记立即生效、待命优先抑制 allowAutoWake CLI 与权限撤销即时打断", async (t) => {
  const dir = createTempDir(t, "archive-crossproc-standby-");
  const codexHome = path.join(dir, "codex");
  const targetId = "01a26daa-c495-7c61-9ac2-d790ad8c3333";
  const rolloutDir = path.join(codexHome, "sessions", "2026", "12", "14");
  fs.mkdirSync(rolloutDir, { recursive: true });
  fs.writeFileSync(
    path.join(rolloutDir, `rollout-2026-12-14T00-00-00-${targetId}.jsonl`),
    [
      JSON.stringify({ timestamp: "2026-12-14T00:00:00Z", type: "session_meta", payload: { id: targetId, cwd: dir } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:01Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "hi" }] } } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:02Z", type: "event_msg", payload: { type: "task_complete" } }),
    ].join("\n"),
    "utf-8",
  );

  // 单常驻服务共享同一 ContextMailbox 实例（待命态纯内存，不落盘 standbyLeases）
  const registry = new SourcePluginRegistry([], {
    env: { CODEX_HOME: codexHome, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir, registry.pluginHost);

  const waitTask = mailbox.waitForClaim(
    {
      targetSource: "codex",
      targetConversationId: targetId,
    },
    {
      timeoutMs: 8000,
      pollMs: 50,
    },
  );
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(mailbox.listStandbySessions().length, 1);
  assert.equal(
    mailbox.isTargetStandby({ targetSource: "codex", targetConversationId: targetId }),
    true,
  );

  // allowAutoWake 开启时，若目标处于待命等待，严禁额外拉起后台 CLI 抢锁
  const store = new McpConfigStore(path.join(dir, "mcp.json"));
  await store.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: ["codex"],
  });
  let autoWakeRuns = 0;
  const gateway = new McpGateway({
    registry,
    configStore: store,
    mailbox,
    stdioEntryPath: path.join(dir, "mcp.mjs"),
    canWakeSource: () => true,
    wakeRunner: async () => {
      autoWakeRuns++;
    },
  });
  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: store,
    mcpGateway: gateway,
    serveStatic: false,
    bindAddress: "127.0.0.1",
    port: 0,
    dataDir: dir,
    userHome: dir,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const mcpHeaders = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  const initRes = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: mcpHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "crossproc-test", version: "1.0.0" },
      },
    }),
  });
  const sessionId = initRes.headers.get("mcp-session-id")!;
  let rpcId = 2;
  async function callMcp(name: string, args: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { ...mcpHeaders, "mcp-session-id": sessionId },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: rpcId++,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    return {
      isError: Boolean(json.result?.isError),
      text: json.result?.content?.[0]?.text ?? "",
    };
  }

  const enqueueResp = await callMcp("roamer_ask", {
    source: "codex",
    conversationId: targetId,
    prompt: "待命优先直达消息",
    waitSec: 0,
  });
  assert.equal(enqueueResp.isError, false);
  const enqueueData = JSON.parse(enqueueResp.text) as Record<string, unknown>;
  assert.equal(enqueueData.handedToStandby, true);
  assert.equal(autoWakeRuns, 0);

  const claimed = await waitTask;
  assert.equal(claimed.item?.content, "待命优先直达消息");

  // 停止待命：正在阻塞等待的 waitForClaim 立即收到 stopped=true
  const waitTask2 = mailbox.waitForClaim(
    {
      targetSource: "codex",
      targetConversationId: targetId,
    },
    {
      timeoutMs: 8000,
      pollMs: 50,
    },
  );
  await new Promise((r) => setTimeout(r, 80));
  await mailbox.stopStandby({
    targetSource: "codex",
    targetConversationId: targetId,
  });
  const stoppedResult = await waitTask2;
  assert.equal(stoppedResult.stopped, true);
  assert.equal(stoppedResult.item, null);
  assert.equal(
    await mailbox.claim({ targetSource: "codex", targetConversationId: targetId }, "mcp"),
    null,
  );

  // 清除停止标记后测试权限撤销即时打断阻塞中的 roamer_standby
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: targetId,
      collabKind: "standby",
      content: "重置待命许可",
    },
    "web",
  );
  await mailbox.claim({ targetSource: "codex", targetConversationId: targetId }, "mcp");

  const waitDuringRevoke = callMcp("roamer_standby", {
    mode: "wait",
    source: "codex",
    conversationId: targetId,
    timeoutSec: 25,
  });
  await new Promise((r) => setTimeout(r, 80));
  await fetch(`${baseUrl}/api/mcp/config`, {
    method: "PATCH",
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    body: JSON.stringify({ exposedSources: [] }),
  });
  const revokedResult = await waitDuringRevoke;
  assert.equal(revokedResult.isError, true);
  assert.match(revokedResult.text, /权限已变更或撤销|未公开或已禁用/);
});

test("HTTP 202 非阻塞 enqueue-and-run / resume、待命自动转交、原子结对与旧控制消息自动作废", async (t) => {
  const dir = createTempDir(t, "archive-http-202-");
  const registry = new SourcePluginRegistry([], {
    env: { CODEX_HOME: dir, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir, registry.pluginHost);
  const store = new McpConfigStore(path.join(dir, "mcp.json"));

  const targetA = "01a26daa-c495-7c61-9ac2-d790ad8c4444";
  const targetB = "01a26daa-c495-7c61-9ac2-d790ad8c5555";
  let releaseCli = () => {};
  let rejectCli = (_err: Error) => {};
  let cliCallCount = 0;
  let signalStart!: () => void;
  const started = new Promise<void>(resolve => { signalStart = resolve; });

  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: store,
    serveStatic: false,
    bindAddress: "127.0.0.1",
    port: 0,
    dataDir: dir,
    userHome: dir,
    cliRunner: async () => {
      cliCallCount++;
      signalStart();
      await new Promise<void>((resolve, reject) => {
        releaseCli = resolve;
        rejectCli = reject;
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const jsonHeaders = { Origin: baseUrl, "Content-Type": "application/json" };

  // 1. 原子结对 /api/mailbox/pair：共享 chainId，30 分钟 TTL，重复发起自动作废同目标旧握手消息
  const pair1Res = await fetch(`${baseUrl}/api/mailbox/pair`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      standby: {
        targetSource: "codex",
        targetConversationId: targetA,
        deliveryMode: "wake_on_stop",
        content: "待命协议 v1",
      },
      pairing: {
        targetSource: "codex",
        targetConversationId: targetB,
        deliveryMode: "wake_on_stop",
        content: "主控协议 v1",
      },
    }),
  });
  assert.equal(pair1Res.status, 200);
  const pair1 = (await pair1Res.json()) as {
    standby: { id: string; chainId: string; expiresAt: string };
    pairing: { id: string; chainId: string; expiresAt: string };
  };
  assert.equal(pair1.standby.chainId, pair1.pairing.chainId);
  const ttlMs = Date.parse(pair1.standby.expiresAt) - Date.now();
  assert.ok(ttlMs > 25 * 60_000 && ttlMs <= 31 * 60_000);

  const pair2Res = await fetch(`${baseUrl}/api/mailbox/pair`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      standby: {
        targetSource: "codex",
        targetConversationId: targetA,
        deliveryMode: "wake_on_stop",
        content: "待命协议 v2",
      },
      pairing: {
        targetSource: "codex",
        targetConversationId: targetB,
        deliveryMode: "wake_on_stop",
        content: "主控协议 v2",
      },
    }),
  });
  assert.equal(pair2Res.status, 200);
  const afterSecondPair = await mailbox.list();
  assert.equal(afterSecondPair.find((m) => m.id === pair1.standby.id)?.status, "cancelled");
  assert.equal(afterSecondPair.find((m) => m.id === pair1.pairing.id)?.status, "cancelled");

  // 清理控制消息后验证 202 非阻塞 enqueue-and-run
  await mailbox.stopStandby({ targetSource: "codex", targetConversationId: targetA }, pair1.standby.chainId);
  for (const m of await mailbox.list()) {
    if (m.status === "queued") await mailbox.cancel(m.id);
  }

  // 2. POST /api/mailbox/enqueue-and-run 立即返回 202（不阻塞等待 CLI 完成）
  const runRes = await fetch(`${baseUrl}/api/mailbox/enqueue-and-run`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      targetSource: "codex",
      targetConversationId: targetA,
      content: "非阻塞立即追问",
      confirmed: true,
    }),
  });
  assert.equal(runRes.status, 202);
  const runJson = (await runRes.json()) as {
    item: { id: string; status: string };
    handedToStandby: boolean;
  };
  assert.equal(runJson.handedToStandby, false);
  assert.equal(runJson.item.status, "running");
  await started;
  assert.equal(cliCallCount, 1);

  releaseCli();
  await mailbox.drainExecutions();
  const settledItem = (await mailbox.list()).find((m) => m.id === runJson.item.id);
  assert.equal(settledItem?.status, "delivered");
  assert.equal(settledItem?.deliveredBy, "cli");

  // 3. 目标处于待命接收中时，enqueue-and-run 直接转交待命端（handedToStandby=true），不启动 CLI
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: targetB,
      collabKind: "standby",
      content: "开启 B 待命",
    },
    "web",
  );
  await mailbox.claim({ targetSource: "codex", targetConversationId: targetB }, "mcp");
  const waiterB = mailbox.waitForClaim(
    {
      targetSource: "codex",
      targetConversationId: targetB,
    },
    {
      timeoutMs: 5000,
      pollMs: 50,
    },
  );
  await new Promise((r) => setTimeout(r, 60));

  const handoffRes = await fetch(`${baseUrl}/api/mailbox/enqueue-and-run`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      targetSource: "codex",
      targetConversationId: targetB,
      content: "转交待命会话",
      confirmed: true,
    }),
  });
  assert.equal(handoffRes.status, 200);
  const handoffJson = (await handoffRes.json()) as { handedToStandby: boolean };
  assert.equal(handoffJson.handedToStandby, true);
  assert.equal(cliCallCount, 1);
  const claimedByB = await waiterB;
  assert.equal(claimedByB.item?.content, "转交待命会话");

  // 4. POST /api/mailbox/resume 默认非阻塞返回 202，后台失败待核对并保存 lastError
  const queuedForResume = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: targetA,
      content: "后台续跑失败测试",
    },
    "web",
  );
  const resumed = new Promise<void>(resolve => { signalStart = resolve; });
  const resumeRes = await fetch(`${baseUrl}/api/mailbox/resume`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      id: queuedForResume.id,
      confirmed: true,
    }),
  });
  assert.equal(resumeRes.status, 202);
  await resumed;
  rejectCli(new Error("simulated background cli error"));
  await mailbox.drainExecutions();
  const afterResumeFail = (await mailbox.list()).find((m) => m.id === queuedForResume.id);
  assert.equal(afterResumeFail?.status, "needs_review");
  assert.match(afterResumeFail?.lastError || "", /simulated background cli error/);
});

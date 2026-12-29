/** 运行在沙箱内的插件决定协议步骤；宿主独占进程、请求编号、时限和中止控制。 */
export interface ProtocolCall {
  method: string;
  params: Record<string, unknown>;
}

export interface ProtocolRequest {
  kind: "request";
  before?: ProtocolCall;
  call: ProtocolCall;
  state: unknown;
}

export interface ProtocolPlan {
  commandKey: string;
  args: string[];
  first: ProtocolRequest;
  completionMethod: string;
}

export type ProtocolStep = ProtocolRequest
  | { kind: "wait"; conversationId: string; state: unknown; interrupt: ProtocolCall }
  | { kind: "ignore" }
  | { kind: "complete" }
  | { kind: "failed"; message: string };

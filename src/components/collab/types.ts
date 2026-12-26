import type { Harness, MailReference } from "../../../shared/types";

export interface CollabSide {
  source: Harness;
  id: string;
  title: string;
  cwd?: string;
  sourceUri?: string;
  clientChannel?: "desktop" | "cli";
  running: boolean;
}

export interface CreateConversationDraft {
  sourceId: string;
  cwd?: string;
  prompt?: string;
  references?: MailReference[];
  model?: string;
  effort?: string;
  serviceTier?: string;
}

import type { Harness } from "../../../shared/types";

export interface CollabSide {
  source: Harness;
  id: string;
  title: string;
  cwd?: string;
  sourceUri?: string;
  clientChannel?: "desktop" | "cli";
  running: boolean;
}

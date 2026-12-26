import { MailboxEngine } from "../../core/mailbox-engine";
import type { PluginHost } from "../../core/plugin-host";
import { resolveAppDataDir } from "../env";
export * from "../../core/mailbox-engine";

export class ContextMailbox extends MailboxEngine {
  constructor(dir = resolveAppDataDir(), host?: PluginHost) {
    super(dir, host);
  }
}

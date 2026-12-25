import type { QueuedMessage } from '@ferretry/core-mailbox/contract';

/** Presentation port for `fy queue`: one line at a time; failures travel as thrown errors. */
export interface QueueOutput {
  report(message: string): void;
}

/** The daemon calls `fy queue` needs; the command never sees a URL or a status code. */
export interface QueueGateway {
  /** Every message the ferret's durable queue holds, oldest first. */
  messages(ferret: string): Promise<readonly QueuedMessage[]>;
  /** Why the ferret has not started, from the start line; `undefined` when it is not waiting there or the daemon cannot say (never throws). */
  startWait?(ferret: string): Promise<string | undefined>;
  /** New words for a message that is still waiting. */
  edit(ferret: string, messageId: string, text: string): Promise<QueuedMessage>;
  /** Takes back a message that is still waiting. */
  cancel(ferret: string, messageId: string): Promise<QueuedMessage>;
}

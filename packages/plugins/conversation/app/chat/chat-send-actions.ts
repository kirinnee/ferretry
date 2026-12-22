/** Queue observation and ledger actions kept beside the log, independent of transcript reading. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ChatCompanionControl } from './chat-companions.ts';
import { cancelSend, retrySend, submitSend } from './chat-reads.ts';

export const queueWatcher =
  (control: { readonly current: Pick<ChatCompanionControl, 'watchQueue'> | null | undefined }) => (): (() => void) =>
    control.current?.watchQueue() ?? (() => undefined);

/**
 * A ledger row's Retry, bound to one ferret: re-sends under the send's ORIGINAL id — which the daemon
 * types again only when it proved the message absent, or when the reader chose "send again anyway"
 * on an unconfirmed one — then asks for fresh evidence so the row moves at once.
 */
export const sendRetrier =
  (
    client: Pick<PluginClient, 'call'> | null,
    ferretId: string,
    refresh: () => void,
  ): ((record: { readonly sendId: string }, force: boolean) => Promise<boolean>) =>
  async (record, force) => {
    if (client === null) return false;
    await retrySend(client, ferretId, record.sendId, force);
    refresh();
    return true;
  };

/**
 * A ledger row's Cancel, bound to one ferret: takes the send back (erasing it from the agent's composer
 * when it is sitting typed there), then asks for fresh evidence so the row moves at once. The daemon's
 * refusal reaches the caller as a rejection carrying its own sentence.
 */
export const sendCanceller =
  (
    client: Pick<PluginClient, 'call'> | null,
    ferretId: string,
    refresh: () => void,
  ): ((record: { readonly sendId: string }) => Promise<boolean>) =>
  async record => {
    if (client === null) return false;
    await cancelSend(client, ferretId, record.sendId);
    refresh();
    return true;
  };

/**
 * A ledger row's Press Enter, bound to one ferret: presses Enter ONCE for a send sitting typed in the
 * agent's composer, then asks for fresh evidence. The daemon refuses unless the composer holds exactly
 * that message.
 */
export const sendSubmitter =
  (
    client: Pick<PluginClient, 'call'> | null,
    ferretId: string,
    refresh: () => void,
  ): ((record: { readonly sendId: string }) => Promise<boolean>) =>
  async record => {
    if (client === null) return false;
    await submitSend(client, ferretId, record.sendId);
    refresh();
    return true;
  };

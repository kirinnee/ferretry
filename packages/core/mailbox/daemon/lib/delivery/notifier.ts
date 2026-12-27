import type { SessionId } from '../../../contract/index.ts';
import type { SendMessageRequest } from './service.ts';
import type { SendFailureNotifier } from './tracker.ts';
import { agentStoppedRemedy } from '../passive-lead.ts';
import { sendArrivedNotice, sendFailureNotice, sendStuckNotice } from '../../../contract/index.ts';
import type { LedgerRecord as SendRecord } from '../../../contract/index.ts';
import { type SendRepository, TERMINAL_SEND_STATUSES } from '../../../contract/index.ts';

/**
 * What a ferret is told when its message reached a ferret that is stopped: not delivered, and why. A stop stays stopped, so
 * no message starts the ferret again; the sentence names how the sender can (`agentStoppedRemedy`).
 */
const stoppedNotice = (name: string, id: SessionId, sendId: string, clientName: string): string =>
  `Ferretry did not deliver your message to ${name} (send ${sendId}): ${name} is stopped, and a message never ` +
  `starts it, so nothing was typed. ${agentStoppedRemedy(id, clientName)}`;

/**
 * Hands a failed peer send back to the agent that sent it, as a message in ITS session.
 *
 * An agent has nobody to press Retry for it, and its own `send` call returned long ago — so the
 * daemon tells it, through the same send every other message takes, and leaves the decision with it.
 * The notice is keyed by the failed send's id, so a restart that re-derives the failure cannot tell
 * the agent twice; and it is sent as the DAEMON, which nothing retries and which never notifies, so a
 * notice that itself cannot be delivered ends there instead of echoing.
 */
export class AgentSendFailureNotifier implements SendFailureNotifier {
  constructor(
    private readonly sends: { send(request: SendMessageRequest): Promise<unknown> },
    private readonly repository: Pick<SendRepository, 'read' | 'resolveSender'>,
    private readonly clientName: string,
    /** Whether the notice `noticeId` was sent to this ferret (its row in that ferret's own send ledger). */
    private readonly wasTold: (ferret: SessionId, noticeId: string) => Promise<boolean>,
  ) {}

  async notify(sender: string, recipient: SessionId, record: SendRecord, dedupeId?: string): Promise<void> {
    const from = await this.repository.resolveSender(sender);
    if (from === undefined) return;
    const to = await this.repository.read(recipient);
    await this.sends.send({
      id: from.id,
      sendId: `send-failed:${recipient}:${dedupeId ?? record.sendId}`,
      message: sendFailureNotice(to?.teammate ?? recipient, record, this.clientName),
      origin: 'daemon',
      by: { kind: 'ferretry', feature: 'Delivery' },
    });
  }

  /**
   * Tells the agent that sent `record` that it DID arrive, once (`send-arrived:<recipient>:<send id>`), and ONLY when that
   * agent was told otherwise before: its own ledger holds the failure notice of the same send. A sender that was never told
   * hears nothing, and neither does one that has ended: a correction is no reason to try again for ever.
   */
  async arrived(sender: string, recipient: SessionId, record: SendRecord, dedupeId?: string): Promise<void> {
    const from = await this.repository.resolveSender(sender);
    if (from === undefined || TERMINAL_SEND_STATUSES.has(from.status)) return;
    const key = `${recipient}:${dedupeId ?? record.sendId}`;
    if (!(await this.wasTold(from.id, `send-failed:${key}`))) return;
    const to = await this.repository.read(recipient);
    await this.sends.send({
      id: from.id,
      sendId: `send-arrived:${key}`,
      message: sendArrivedNotice(to?.teammate ?? recipient, record),
      origin: 'daemon',
      by: { kind: 'ferretry', feature: 'Delivery' },
    });
  }

  /**
   * Tells the agent that sent a message it is NOT DELIVERED because the recipient is stopped (`stoppedNotice`), once:
   * keyed `send-stopped:<recipient>:<send id>`, and sent as the daemon, which never starts a stopped sender either.
   */
  async notifyStopped(sender: string, recipient: SessionId, sendId: string): Promise<void> {
    const from = await this.repository.resolveSender(sender);
    if (from === undefined) return;
    const to = await this.repository.read(recipient);
    await this.sends.send({
      id: from.id,
      sendId: `send-stopped:${recipient}:${sendId}`,
      message: stoppedNotice(to?.teammate ?? recipient, recipient, sendId, this.clientName),
      origin: 'daemon',
      by: { kind: 'ferretry', feature: 'Delivery' },
    });
  }

  /**
   * Tells the agent that sent `record` it is STUCK (`sendStuckNotice`), once: keyed `send-stuck:<recipient>:<send id>`,
   * so the same send is never announced twice, and sent as the daemon, which nothing retries.
   */
  async notifyStuck(sender: string, recipient: SessionId, record: SendRecord, waitedMs: number): Promise<void> {
    const from = await this.repository.resolveSender(sender);
    if (from === undefined) return;
    const to = await this.repository.read(recipient);
    await this.sends.send({
      id: from.id,
      sendId: `send-stuck:${recipient}:${record.sendId}`,
      message: sendStuckNotice(to?.teammate ?? recipient, record, waitedMs),
      origin: 'daemon',
      by: { kind: 'ferretry', feature: 'Delivery' },
    });
  }
}

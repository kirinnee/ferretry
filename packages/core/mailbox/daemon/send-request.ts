import type { LaunchOrigin } from '@ferretry/core-ferrets/contract';
import type { LedgerRecord, QueueAuthor } from '../contract/index.ts';
import type { QueuedSend } from './adapters/send-path-delivery.ts';
import type { SendLaps } from './send-timing.ts';

/**
 * What a send can carry beyond its text. `attachmentIds` are handed to the agent as files ({@link deliverAttachments}).
 * `label` is the sender's own (`blocker`, `action`, `fyi`): the queue holds and batches by it, and the banner it is typed under
 * names it.
 */
export interface UnwiredSend {
  /**
   * Who a revive this send causes is FOR: the admitted credential's, never the sender's attribution. Required, so a caller
   * that does not say who is sending does not compile.
   */
  readonly origin: LaunchOrigin;
  readonly attachmentIds?: readonly string[] | undefined;
  /** The name each attached file goes by in THIS message, in the order of `attachmentIds` (the number a person wrote: `picture-4-lamp.jpg`). Absent: each file's stored name. */
  readonly attachmentNames?: readonly string[] | undefined;
  readonly label?: unknown;
  readonly now?: boolean | undefined;
  readonly replyExpected?: boolean | undefined;
}

export type TypedSend = UnwiredSend & {
  readonly message: string;
  readonly sendId: string;
  readonly retryOf?: string | undefined;
  readonly senderSessionId?: string | undefined;
  /** The Warden is speaking (`ConversationCaller` `warden`): typed bare, recorded as the daemon's own. */
  readonly warden?: true;
  /** The Warden's passive inbox receipt for a live autonomous lead: never typed, queued, revived or tracked. */
  readonly liveLead?: true;
  /** Agenda's turn-end check is speaking (`ConversationCaller` `agenda`): typed bare, recorded as the daemon's own. */
  readonly agenda?: true;
  /** Agenda's note for the next message (`delivery: 'with-next'`): kept, never typed on its own. */
  readonly withNext?: true;
  /** The loops runner is speaking (`ConversationCaller` `loops`): typed bare, recorded as the daemon's own, never reviving. */
  readonly loops?: true;
  /** The Board is speaking (`ConversationCaller` `board`): typed bare, recorded as the daemon's own (chip: Board), never reviving. */
  readonly board?: true;
  /** A guest is speaking (`lib/guest-send.ts`): already framed, recorded as the daemon's own (chip: Guest), never reviving. */
  readonly guest?: true;
  /**
   * The daemon itself is the sender (a failed-send notice): recorded as the daemon's own under the Delivery feature,
   * with no sender session, so nothing retries it and a notice that cannot be delivered never notifies anybody.
   */
  readonly notice?: true;
  /** The terminals plugin's notice (also a `notice`): its sender chip reads Terminals, not Delivery. */
  readonly terminals?: true;
  /** The session monitor is waking a ferret whose declared wait ended: Ferretry · Monitor, never reviving a stopped one. */
  readonly monitor?: true;
  /** The queue's own entry under `sendId` is what is delivered, so it is not an earlier send of that id. */
  readonly queued?: true;
  /** Who the daemon is, when it is the sender: the sender chip, in place of the one a flag names. */
  readonly by?: QueueAuthor | undefined;
  /** Two or more ferret messages delivered as one turn (the queue's combined delivery). */
  readonly parts?: QueuedSend['parts'];
  /** The port's own timing record of this send (log-only, owned by that request). */
  readonly timing?: SendLaps | undefined;
};

export type TypedTextRequest = Pick<
  TypedSend,
  'label' | 'replyExpected' | 'message' | 'senderSessionId' | 'parts' | 'retryOf'
>;
export interface RenderedWords {
  readonly text: string;
  readonly fromName?: string;
  readonly retry?: LedgerRecord;
}

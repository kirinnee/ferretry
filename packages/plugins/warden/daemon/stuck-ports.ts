import type { QueuedMessage } from './lib/protocol.ts';
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import {
  type DrivenAssist,
  DrivenKeys,
  type InboxSend,
  type StuckInboxList,
  type StuckInputList,
  type StuckInputPress,
  type StuckInputSend,
  type WardenStuckInboxPort,
  type WardenStuckInputPort,
} from './lib/index.ts';

/** At most this many pages of one ferret's send ledger are read in one look (a ledger is bounded; a loop is a bug). */
const SEND_PAGES = 64;

/** Every send one ferret was sent, the latest line of each. Throws when Conversation cannot be read. */
export async function readSends(conversation: ConversationApi, ferret: FerretId, requireComplete = false) {
  const sends = [];
  let cursor: string | undefined;
  for (let page = 0; page < SEND_PAGES; page++) {
    const listed = await conversation.sends(ferret, cursor);
    sends.push(...listed.sends);
    if (listed.nextCursor === undefined || listed.nextCursor === null) return sends;
    cursor = listed.nextCursor;
  }
  if (requireComplete) throw new Error('send ledger pagination is incomplete');
  return sends;
}

/** The ledger as the stuck-input check reads it: the fields of a wire record it needs, no message text. */
function stuckInputSendOf(send: Awaited<ReturnType<typeof readSends>>[number]): StuckInputSend {
  return {
    sendId: send.sendId,
    path: send.path,
    fate: send.fate,
    acceptedAt: send.acceptedAt,
    attemptAt: send.attemptAt,
    fateAt: send.fateAt,
    deadlineAt: send.deadlineAt,
    typedNotSent: send.typedNotSent,
    held: send.held,
    unaccountedReason: send.unaccountedReason,
    fromName: send.fromName,
  };
}

/** Where the stalled mark is said: the journal, beside the health mark Ferrets puts on the ferret. */
export interface StalledMarkLog {
  record(type: string, data: Readonly<Record<string, string>>): void;
}

/** What the stuck ports need of Ferrets: the stalled mark, and who may be pressed behind the screen proof (`driven-keys.ts`). */
export interface StuckFerrets extends Pick<FerretsApi, 'markStalled'> {
  readonly keys?: DrivenKeys;
}

/**
 * Ferrets as the two stuck ports read them: the stalled mark, and the gate every key in a ferret the owner drives passes
 * (`driven-keys.ts`). `late` is read when a key is made, never when this is wired: the screen proof is built by a feature that
 * starts after the sweep's.
 */
export function drivenFerrets(
  ferrets: Pick<FerretsApi, 'markStalled' | 'get'>,
  late: { readonly driven?: DrivenAssist },
): StuckFerrets {
  return {
    markStalled: async (ferret, stalled) => (await ferrets.markStalled?.(ferret, stalled)) ?? false,
    keys: new DrivenKeys(
      () => late.driven,
      async sessionId => (await ferrets.get(sessionId as FerretId))?.mode,
      async sessionId => (await ferrets.get(sessionId as FerretId)) !== undefined,
    ),
  };
}

/** The outcome a driven ferret's recorded key answers for a message that was already pressed once: never a second Enter. */
const recordedPress = (outcome: string): StuckInputPress =>
  outcome === 'submitted' || outcome === 'absent' || outcome === 'refused' ? outcome : 'holding';

/**
 * The ledger a stuck-input check reads. A ferret the owner drives with a send of ours typed in its box is read only while the
 * screen proof says `idle`: held and typing read as no ledger (nothing is flagged, nothing is said), an unreadable screen the
 * same and said once (`driven-keys.ts`).
 */
async function drivenLedger(
  keys: DrivenKeys | undefined,
  sessionId: string,
  sends: readonly StuckInputSend[],
): Promise<readonly StuckInputSend[]> {
  const typed = sends.find(send => send.typedNotSent === true);
  if (keys === undefined || typed === undefined || !(await keys.isDriven(sessionId))) return sends;
  return (await keys.gate('own-unsent-text', sessionId, typed.sendId)) === 'go' ? sends : [];
}

/**
 * One Enter on a send's own text in a ferret the owner drives: the recorded outcome when it was pressed before, else the
 * screen proof once more, then the claim BEFORE the key, the key, its outcome and ONE Activity line with the reason.
 */
async function drivenEnter(
  keys: DrivenKeys,
  check: 'own-unsent-text' | 'stuck-queue',
  sessionId: string,
  sendId: string,
  press: () => Promise<StuckInputPress>,
): Promise<StuckInputPress> {
  const before = await keys.prior(sessionId, sendId);
  if (before !== undefined) return recordedPress(before);
  if ((await keys.gate(check, sessionId, sendId)) !== 'go') return 'refused';
  await keys.claim(sessionId, sendId);
  // A throw may have pressed: it stays as the one key (`holding`). Only a plain refusal is proved not pressed.
  const pressed = await press().catch((): StuckInputPress => 'holding');
  if (pressed === 'refused') {
    // Mid-turn (or other words in the box) at that moment: no key was made, so the message may be tried again, three times at most.
    if ((await keys.refused(sessionId, sendId)) === 'again') return 'refused';
    keys.noted(
      {
        sessionId,
        outcome: 'held',
        detail: `Gave up pressing Enter on Ferretry's own message (send ${sendId}) in a ferret you drive: the send path refused it 3 times.`,
        reason: 'Each time the box held other words or the ferret was mid-turn; nothing was pressed.',
      },
      check,
    );
    return 'refused';
  }
  await keys.settle(sessionId, sendId, pressed);
  keys.noted(
    {
      sessionId,
      outcome: pressed === 'submitted' ? 'done' : pressed === 'holding' ? 'failed' : 'held',
      detail: `Pressed Enter once on Ferretry's own message (send ${sendId}) left unsent in the box of a ferret you drive: ${pressed}.`,
      reason: `The box held exactly that text, the send was still owed${check === 'stuck-queue' ? ', its queue waited behind it' : ''}, and nobody had the screen.`,
    },
    check,
  );
  return pressed;
}

/**
 * The Warden's `input_stuck` port over Conversation (B187 C1): the ledger it reads, the ONE verified Enter its
 * `warden` caller may ask for, the taken-back pointer the send path reads, and the machine notice. Everything is
 * through Conversation's contract, never around it.
 *
 * `markStalled` / `clearStalled` put Ferrets' `stalled` health mark on the ferret (`FerretsApi.markStalled`, the Warden's
 * alone: only a running ferret, never over a more telling mark) and are journalled as well
 * (`fleet.warden_input_stalled` / `…_unstalled`). Without Ferrets' member they are journalled only.
 */
export function conversationStuckInput(
  conversation: ConversationApi,
  notice: Pick<StuckInputList, 'add' | 'remove'>,
  log: StalledMarkLog,
  ferrets?: StuckFerrets,
): WardenStuckInputPort {
  const keys = ferrets?.keys;
  return {
    sends: async sessionId =>
      await drivenLedger(keys, sessionId, (await readSends(conversation, sessionId as FerretId)).map(stuckInputSendOf)),
    resubmit: async (sessionId, sendId): Promise<StuckInputPress> => {
      if (conversation.resubmitStuck === undefined) return 'refused';
      const press = async (): Promise<StuckInputPress> => {
        const pressed = await conversation.resubmitStuck?.(sessionId as FerretId, { kind: 'warden' }, sendId);
        return pressed?.ok === true ? pressed.value : 'refused';
      };
      return keys !== undefined && (await keys.isDriven(sessionId))
        ? await drivenEnter(keys, 'own-unsent-text', sessionId, sendId, press)
        : await press();
    },
    ...(conversation.retractedDraft === undefined
      ? {}
      : { retracted: async (sessionId: string) => await conversation.retractedDraft?.(sessionId as FerretId) }),
    markStalled: async (sessionId, reason) => {
      log.record('fleet.warden_input_stalled', { sessionId, reason });
      await ferrets?.markStalled?.(sessionId as FerretId, true);
    },
    clearStalled: async sessionId => {
      log.record('fleet.warden_input_unstalled', { sessionId });
      await ferrets?.markStalled?.(sessionId as FerretId, false);
    },
    add: async entry => await notice.add(entry),
    remove: async sessionId => await notice.remove(sessionId),
  };
}

/**
 * The Warden's `inbox_stuck` port over Conversation (B187 C1). A READ OF THE LEDGER IS A LOOK: Conversation's
 * `sends` asks the send tracker to look first (bounded), so `trackerLook` is that read. The verified finish of a draft
 * that is provably ours is the same single Enter `resubmitStuck` presses for the open send whose text the tracker saw
 * typed. `deliveryLook` is the Mailbox's own deliverer look, carried on Conversation's port (`deliveryLook`); a daemon
 * whose port does not carry it looks at nothing, as the deliverer already looks on its own schedule and at every turn boundary.
 */
export function conversationStuckInbox(
  conversation: ConversationApi,
  notice: Pick<StuckInboxList, 'add' | 'remove'>,
  ferrets?: StuckFerrets,
): WardenStuckInboxPort {
  const keys = ferrets?.keys;
  const inboxSends = async (sessionId: string): Promise<readonly InboxSend[]> =>
    (await readSends(conversation, sessionId as FerretId)).map(send => ({
      sendId: send.sendId,
      path: send.path,
      fate: send.fate,
      held: send.held,
      typedNotSent: send.typedNotSent,
    }));
  return {
    // A queue has no write stamp on Conversation's port: its newest line stands for it, and an empty queue has none.
    queueWrittenAt: async sessionId => {
      const queue = await conversation.queue(sessionId as FerretId);
      const stamps = queue.messages.map(message => Date.parse(message.stateAt)).filter(Number.isFinite);
      return stamps.length === 0 ? undefined : Math.max(...stamps);
    },
    queue: async sessionId => {
      const messages = (await conversation.queue(sessionId as FerretId)).messages as readonly QueuedMessage[];
      const waiting = messages.find(message => message.state === 'queued' || message.state === 'typing');
      // A driven ferret's queue is read as stuck only while its screen reads idle: otherwise this read throws, which the sweep
      // treats as "not read this sweep" (nothing flagged, nothing said, the memory kept), and it looks again at the next.
      if (waiting === undefined || keys === undefined || !(await keys.isDriven(sessionId))) return messages;
      const verdict = await keys.gate('stuck-queue', sessionId, waiting.id);
      if (verdict === 'go') {
        await keys.freed(sessionId, waiting.id);
        return messages;
      }
      if (verdict === 'wait') await keys.waited('stuck-queue', sessionId, waiting.id);
      throw new Error('a person has the ferret’s screen, or it cannot be read');
    },
    sends: inboxSends,
    trackerLook: async sessionId => {
      // The look can type a message again that is PROVEN never to have arrived: in a driven ferret only behind the screen proof.
      if (keys !== undefined && (await keys.isDriven(sessionId))) {
        if ((await keys.gate('stuck-queue', sessionId, 'look')) !== 'go') return;
      }
      await conversation.sends(sessionId as FerretId);
    },
    finishOwnDraft: async sessionId => {
      const sends = await readSends(conversation, sessionId as FerretId);
      const typed = sends.find(send => send.typedNotSent === true && send.fate !== 'delivered');
      if (typed === undefined || conversation.resubmitStuck === undefined) return 'foreign';
      const press = async (): Promise<StuckInputPress> => {
        const pressed = await conversation.resubmitStuck?.(sessionId as FerretId, { kind: 'warden' }, typed.sendId);
        return pressed?.ok === true ? pressed.value : 'refused';
      };
      const pressed =
        keys !== undefined && (await keys.isDriven(sessionId))
          ? await drivenEnter(keys, 'stuck-queue', sessionId, typed.sendId, press)
          : await press();
      return pressed === 'submitted' ? 'clear' : 'stuck';
    },
    deliveryLook: async sessionId => {
      // The deliverer's look can type again too: in a driven ferret it is behind the same screen proof as the tracker's.
      if (keys !== undefined && (await keys.isDriven(sessionId))) {
        if ((await keys.gate('stuck-queue', sessionId, 'look')) !== 'go') return;
      }
      await conversation.deliveryLook?.(sessionId as FerretId);
    },
    add: async entry => await notice.add(entry),
    remove: async sessionId => await notice.remove(sessionId),
  };
}

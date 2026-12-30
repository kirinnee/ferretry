/**
 * THE OWNER'S ANSWERS ON AGENDA ITEMS, IN THE CHAT FROM THE PRESS ON. The half that holds them on this device (Agenda) gives them through the
 * `conversation.device-replies` hook; here each is put beside the machine's rows, so that at every moment one reply is ONE row under one id:
 * this device's until the machine's own row is on screen, then the machine's, in the same draw.
 *
 * THE ID SAYS WHICH ROUND WAS ANSWERED, NOT WHICH ANSWER: another device may have answered the same round with other words. So the machine's row
 * takes ours only when the machine took our answer (`sent`), or when both say the same (our try landed and its answer was lost). Otherwise ours
 * stands as a row of its own beside it.
 *
 * A row of ours says what a typed message of this device says at the same step: Sending, Waiting ("Queued on this phone"), Sent, Not sent. Never
 * more: that the ferret has it is the machine's to say.
 */

import {
  isConversationDeviceReplies,
  type DeviceReply,
  CONVERSATION_DEVICE_REPLIES_HOOK,
} from '../../contract/index.ts';
import { answerSendId, sameReplyWords } from '@ferretry/core-asks/contract/v2';
import { useAppHook } from '@ferretry/app';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { WAITING_REASON } from '../composer/send-outbox.ts';
import type { LedgerSendRecord } from './send-ledger.ts';

/** The id a reply of ours stands under while the machine's row has another answer under its own. */
export const besideMachines = (id: string): string => `${id}#device`;

/** How the id of every answer's send begins. */
const ANSWER = answerSendId('');

/** The machine sends an answer that failed with nothing typed again under the next id: `<id>~2`, `<id>~3`. */
const NEXT_TRY = /~[1-9][0-9]*$/u;

/** The machine's rows by the first id of their send, the latest try last. */
const byFirstId = (rows: readonly LedgerSendRecord[]): ReadonlyMap<string, readonly LedgerSendRecord[]> => {
  const known = new Map<string, LedgerSendRecord[]>();
  for (const row of rows) {
    const first = row.sendId.replace(NEXT_TRY, '');
    known.set(first, [...(known.get(first) ?? []), row]);
  }
  return known;
};

/**
 * The machine's row of an answer that went out under another name of this device (it was paired anew after the press): the same words, taken since. Asked
 * only for an id made of the giver; every other id is the machine's own.
 */
const underAnotherName = (
  reply: DeviceReply,
  rows: readonly LedgerSendRecord[],
): readonly LedgerSendRecord[] | undefined => {
  if (reply.byGiver !== true) return undefined;
  const same = rows.filter(
    row =>
      row.sendId.startsWith(ANSWER) && row.acceptedAt >= reply.createdAt && sameReplyWords(reply.message, row.message),
  );
  return same.length === 0 ? undefined : same;
};

const isOpen = (row: LedgerSendRecord): boolean => row.fate === 'accepted' || row.fate === 'queued';

const ownRow = (reply: DeviceReply, sendId: string): LedgerSendRecord => ({
  sendId,
  acceptedAt: reply.createdAt,
  message: reply.message,
  attachmentIds: [],
  fate: 'accepted',
  senderKind: 'human',
  outbox: {
    reason: reply.refused ?? WAITING_REASON,
    ...(reply.refused === undefined ? {} : { refused: true as const }),
    phase: reply.phase,
    position: 1,
    of: 1,
    reply: true,
  },
});

export interface JoinedReplies {
  readonly rows: readonly LedgerSendRecord[];
  /** The replies whose machine row the chat shows for good: this device may let them go. */
  readonly shown: readonly string[];
  /** The replies the machine still holds in a row the chat does not show by itself (it waits for the ferret's turn). */
  readonly held: readonly string[];
}

/**
 * Puts this device's replies beside the rows a ferret shows. `machineShown`: the ids whose machine row stands in the chat by itself; `landed`: those of
 * them that stay (`machineLandedIds`).
 */
export const joinDeviceReplies = (
  rows: readonly LedgerSendRecord[],
  replies: readonly DeviceReply[],
  machineShown: ReadonlySet<string>,
  landed: ReadonlySet<string> = machineShown,
): JoinedReplies => {
  if (replies.length === 0) return { rows, shown: [], held: [] };
  const known = byFirstId(rows);
  const own: LedgerSendRecord[] = [];
  const kept = new Set<string>();
  const shown: string[] = [];
  const held: string[] = [];
  // One answer to a round at a time: of two under one id the later one is what the owner said.
  for (const reply of new Map(replies.map(each => [each.id, each])).values()) {
    const machines = known.get(reply.id) ?? underAnotherName(reply, rows);
    const latest = machines?.at(-1);
    // The machine let it go without a trace, or nobody looked for long: only its own record speaks for it now.
    if (reply.wasHeld === true && latest === undefined) continue;
    if (reply.old === true && (latest === undefined || (!isOpen(latest) && !machineShown.has(latest.sendId)))) continue;
    if (machines === undefined || latest === undefined) {
      own.push(ownRow(reply, reply.id));
      continue;
    }
    if (reply.phase !== 'sent' && !machines.some(row => sameReplyWords(reply.message, row.message))) {
      own.push(ownRow(reply, besideMachines(reply.id)));
      continue;
    }
    if (machines.some(row => machineShown.has(row.sendId))) {
      // One that waits for its next try is hidden for a moment when that one is made: this device keeps its own until then.
      if (latest.answerWaits === undefined && machines.some(row => landed.has(row.sendId))) shown.push(reply.key);
      else held.push(reply.key);
      continue;
    }
    kept.add(latest.sendId);
    if (isOpen(latest)) held.push(reply.key);
  }
  const drawn =
    kept.size === 0
      ? rows
      : rows.map(row =>
          // Its own word on where it is stays: this device only keeps the row drawn until the chat shows it by itself.
          kept.has(row.sendId) && row.outbox === undefined && (isOpen(row) || row.fate === 'delivered')
            ? {
                ...row,
                outbox: { reason: WAITING_REASON, phase: 'sent' as const, position: 1, of: 1, kept: true as const },
              }
            : row,
        );
  return { rows: own.length === 0 ? drawn : [...drawn, ...own], shown, held };
};

const NONE: readonly DeviceReply[] = Object.freeze([]);
const nothing = (): readonly DeviceReply[] => NONE;
const never = (): (() => void) => () => undefined;

/** The rows of one ferret's chat with this device's replies among them. With no provider (Agenda off) the rows as they are. */
export function useDeviceReplies(
  daemon: string,
  ferret: string,
  rows: readonly LedgerSendRecord[],
  machineShown: ReadonlySet<string>,
  landed: ReadonlySet<string> = machineShown,
): readonly LedgerSendRecord[] {
  const provided = useAppHook(daemon, CONVERSATION_DEVICE_REPLIES_HOOK);
  const hook = isConversationDeviceReplies(provided) ? provided : undefined;
  const { subscribe, read } = useMemo(
    () =>
      hook === undefined
        ? { subscribe: never, read: nothing }
        : {
            subscribe: (listener: () => void) => hook.subscribe(ferret, listener),
            read: () => hook.entries(ferret),
          },
    [hook, ferret],
  );
  const replies = useSyncExternalStore(subscribe, read, nothing);
  const joined = useMemo(
    () => joinDeviceReplies(rows, replies, machineShown, landed),
    [rows, replies, machineShown, landed],
  );
  useEffect(() => {
    if (joined.shown.length > 0) hook?.confirm(ferret, joined.shown);
    hook?.held(ferret, joined.held);
  }, [hook, ferret, joined]);
  return joined.rows;
}

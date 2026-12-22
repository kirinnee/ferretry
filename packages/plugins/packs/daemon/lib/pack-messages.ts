/**
 * THE PACK'S MESSAGES (`GET /v1/ferrets/:ferretId/pack/messages`; docs/pack-mode.md): a pure fold of what each member's
 * Mailbox stores say was sent TO it. Names, times and an outcome word — never a message's text, which is read here only so a
 * row can be told apart and is dropped at once.
 *
 * TWO STORES, ONE MESSAGE. The delivery queue holds EVERY message a ferret was sent (each sender of a combined delivery
 * separately); the send ledger holds what was typed, under the FIRST sender's id alone. A ledger row whose id the queue
 * already holds is the same message; one the queue lacks (a direct send to an interactive ferret) is added. So the queue
 * decides the outcome and the ledger only fills gaps.
 */
import type { QueuedMessage, SendRecord } from '@ferretry/core-mailbox/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  PACK_MESSAGES_DEFAULT,
  PACK_MESSAGES_MAX,
  type PackLifeline,
  type PackMessage,
  type PackMessageOutcome,
  type PackMessages,
  type PackSender,
} from '../../contract/index.ts';

/** What was read of one member's stores; a store that could not be read is `undefined`. */
export interface MemberMail {
  readonly id: string;
  readonly name: string;
  readonly queue: readonly QueuedMessage[] | undefined;
  readonly sends: readonly SendRecord[] | undefined;
}

/** The limit a request asked for, clamped to what a read may return; anything unreadable is the default. */
export function messagesLimit(raw: string | null | undefined): number {
  const asked = raw === null || raw === undefined || raw.trim() === '' ? Number.NaN : Number(raw);
  if (!Number.isInteger(asked) || asked < 1) return PACK_MESSAGES_DEFAULT;
  return Math.min(asked, PACK_MESSAGES_MAX);
}

const QUEUE_OUTCOME: Readonly<Record<QueuedMessage['state'], PackMessageOutcome>> = {
  queued: 'waiting',
  typing: 'waiting',
  delivered: 'delivered',
  read: 'delivered',
  unconfirmed: 'unsure',
  cancelled: 'not-delivered',
  failed: 'not-delivered',
};

/** A withdrawn send (nothing was ever typed) keeps its own flag on the wire row and is `not-delivered`. */
const LEDGER_OUTCOME: Readonly<Record<SendRecord['fate'], PackMessageOutcome>> = {
  accepted: 'waiting',
  queued: 'waiting',
  delivered: 'delivered',
  unaccounted: 'unsure',
  timed_out: 'not-delivered',
  cancelled: 'not-delivered',
};

/** Who sent it, as one of the three kinds of sender; `undefined` for a ferret outside the pack. */
function senderOf(
  kind: 'human' | 'agent' | 'daemon' | undefined,
  from: string | undefined,
  feature: string | undefined,
  names: ReadonlyMap<string, string>,
): PackSender | 'outside' {
  if (kind === 'daemon') return { kind: 'ferretry', ...(feature === undefined ? {} : { feature }) };
  if (from === undefined || from.trim() === '') return { kind: 'owner' };
  const name = names.get(from);
  return name === undefined ? 'outside' : { kind: 'ferret', id: from, name };
}

/** The messages to the pack's members, newest first, cut to `limit`; `total` is how many there were before the cut. */
export function buildPackMessages(
  root: { readonly id: string; readonly name: string },
  members: readonly MemberMail[],
  options: {
    readonly limit: number;
    readonly includeFerretry: boolean;
    readonly notRead: number;
    readonly nowMs: number;
  },
): PackMessages {
  const names = new Map(members.map(member => [member.id, member.name] as const));
  const lifelines: PackLifeline[] = members.map(({ id, name }) => ({ id, name }));
  const found: PackMessage[] = [];
  let ferretryTotal = 0;
  let fromOutsideTotal = 0;
  let unreadable = 0;
  for (const member of members) {
    // One store that would not open leaves the answer for this member incomplete: it is counted, and what WAS read is still used.
    if (member.queue === undefined || member.sends === undefined) unreadable += 1;
    const to = { id: member.id, name: member.name };
    const seen = new Set<string>();
    const add = (id: string, at: string, sender: PackSender | 'outside', outcome: PackMessageOutcome): void => {
      if (seen.has(id)) return;
      seen.add(id);
      if (sender === 'outside') {
        fromOutsideTotal += 1;
        return;
      }
      if (sender.kind === 'ferretry' && !options.includeFerretry) {
        ferretryTotal += 1;
        return;
      }
      found.push({ id: `${member.id}/${id}`, at: at as PackMessage['at'], from: sender, to, outcome });
    };
    for (const message of member.queue ?? [])
      add(
        message.id,
        message.enqueuedAt,
        senderOf(message.sender, message.from, message.by?.feature, names),
        QUEUE_OUTCOME[message.state],
      );
    // The ledger's own rows: a combined delivery's row carries only the first sender, whose queue row is already seen.
    const queued = new Set((member.queue ?? []).map(message => message.id));
    for (const send of member.sends ?? [])
      if (!queued.has(send.sendId))
        add(
          send.sendId,
          send.acceptedAt,
          senderOf(send.senderKind, send.from, send.by?.feature, names),
          send.withdrawn === true ? 'not-delivered' : LEDGER_OUTCOME[send.fate],
        );
  }
  found.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    root: { id: root.id, name: root.name },
    at: instantFromEpochMs(options.nowMs),
    members: lifelines,
    total: found.length,
    messages: found.slice(0, options.limit),
    ferretryTotal,
    fromOutsideTotal,
    unreadable,
    notRead: options.notRead,
  };
}

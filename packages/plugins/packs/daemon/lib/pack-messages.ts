/**
 * THE PACK'S MESSAGES (`GET /v1/ferrets/:ferretId/pack/messages`; docs/pack-mode.md): a pure fold of what each member's
 * Mailbox stores say was sent TO it. Names, times and an outcome word — never a message's text: {@link reduceMail} keeps one
 * small row per message (id, time, who, outcome) the moment a store is read and drops the rest, so nothing downstream, a cache
 * included, ever holds a word anyone wrote.
 *
 * TWO STORES, ONE MESSAGE. The delivery queue holds EVERY message a ferret was sent (each sender of a combined delivery
 * separately); the send ledger holds what was typed, under the FIRST sender's id alone. A ledger row whose id the queue
 * already holds is the same message; one the queue lacks (a direct send to an interactive ferret) is added. So the queue
 * decides the outcome and the ledger only fills gaps.
 *
 * WHO IS IN THE PACK is the whole LINEAGE the Ferrets registry lists, ended helpers included: a helper that stopped three hours
 * ago is still one of this pack's ferrets, so what it wrote is drawn under its name. A ferret the registry does not list (one
 * archived, or from another pack) is the only kind counted as "outside".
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

/** One message as the fold keeps it: no text, only who, when and what became of it. */
export interface MailRow {
  readonly id: string;
  readonly at: string;
  readonly kind: 'human' | 'agent' | 'daemon' | undefined;
  readonly from: string | undefined;
  readonly feature: string | undefined;
  readonly outcome: PackMessageOutcome;
}

/** What was read of one member's stores. `unreadable` is set when either store would not open (what WAS read is still here). */
export interface MemberMail {
  readonly id: string;
  readonly name: string;
  readonly rows: readonly MailRow[];
  readonly unreadable: boolean;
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

/**
 * One member's two stores, reduced to rows (the queue's first, then the ledger's rows the queue lacks). `undefined` is a store
 * that would not open. The text of every message is dropped here.
 */
export function reduceMail(
  queue: readonly QueuedMessage[] | undefined,
  sends: readonly SendRecord[] | undefined,
): { readonly rows: readonly MailRow[]; readonly unreadable: boolean } {
  const rows: MailRow[] = [];
  const queued = new Set<string>();
  for (const message of queue ?? []) {
    queued.add(message.id);
    rows.push({
      id: message.id,
      at: message.enqueuedAt,
      kind: message.sender,
      from: message.from,
      feature: message.by?.feature,
      outcome: QUEUE_OUTCOME[message.state],
    });
  }
  const seen = new Set(queued);
  for (const send of sends ?? []) {
    if (seen.has(send.sendId)) continue;
    seen.add(send.sendId);
    rows.push({
      id: send.sendId,
      at: send.acceptedAt,
      kind: send.senderKind,
      from: send.from,
      feature: send.by?.feature,
      outcome: send.withdrawn === true ? 'not-delivered' : LEDGER_OUTCOME[send.fate],
    });
  }
  return { rows, unreadable: queue === undefined || sends === undefined };
}

/** Who sent it, as one of the three kinds of sender; `'outside'` for a ferret the lineage does not list. */
function senderOf(row: MailRow, names: ReadonlyMap<string, string>): PackSender | 'outside' {
  if (row.kind === 'daemon')
    return { kind: 'ferretry', ...(row.feature === undefined ? {} : { feature: row.feature }) };
  if (row.from === undefined || row.from.trim() === '') return { kind: 'owner' };
  const name = names.get(row.from);
  return name === undefined ? 'outside' : { kind: 'ferret', id: row.from, name };
}

/**
 * The messages to the pack's members, newest first, cut to `limit`; `total` is how many there were before the cut.
 * `lineage` is every ferret of the pack (the lead first, then its helpers in tree order, ended ones too): they name the senders
 * and are the diagram's lifelines. `read` is the members whose stores were opened; `notRead` counts the rest.
 */
export function buildPackMessages(
  root: { readonly id: string; readonly name: string },
  lineage: readonly PackLifeline[],
  read: readonly MemberMail[],
  options: {
    readonly limit: number;
    readonly includeFerretry: boolean;
    readonly notRead: number;
    readonly nowMs: number;
  },
): PackMessages {
  const names = new Map(lineage.map(member => [member.id, member.name] as const));
  const found: PackMessage[] = [];
  let ferretryTotal = 0;
  let fromOutsideTotal = 0;
  let unreadable = 0;
  for (const member of read) {
    if (member.unreadable) unreadable += 1;
    const to = { id: member.id, name: member.name };
    for (const row of member.rows) {
      const sender = senderOf(row, names);
      if (sender === 'outside') fromOutsideTotal += 1;
      else if (sender.kind === 'ferretry' && !options.includeFerretry) ferretryTotal += 1;
      else
        found.push({
          id: `${member.id}/${row.id}`,
          at: row.at as PackMessage['at'],
          from: sender,
          to,
          outcome: row.outcome,
        });
    }
  }
  found.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    root: { id: root.id, name: root.name },
    at: instantFromEpochMs(options.nowMs),
    members: lineage.map(({ id, name }) => ({ id, name })),
    total: found.length,
    messages: found.slice(0, options.limit),
    ferretryTotal,
    fromOutsideTotal,
    unreadable,
    notRead: options.notRead,
  };
}

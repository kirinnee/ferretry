import { randomUUID } from 'node:crypto';
import type { ChangeMark, Statement } from '@ferretry/kernel/worker-db';
import {
  type AgendaRead,
  type AgendaRound,
  type ItemPage,
  type AgendaSummary,
  type AgendaClosedAs,
  type CloseReason,
  AskIdSchema,
  AskNotFoundError,
  AskRefusedError,
  isOwner,
} from '../../../contract/v2/index.ts';
import { type AskDb, idNumber, idText } from '../store/rows.ts';
import type { JoinedAtOnce } from './nothing-made.ts';
import { type ObjectWrite, planAgendasOf } from './statements.ts';

export const MAX_MESSAGE = 2_048;
export const reused = (requestId: string): AskRefusedError =>
  new AskRefusedError(`request ${requestId} was already used for a different request`, 'request_id_reused');

/** How many OPEN agendas, and then how many closed ones, one topic read lists; a list of agendas pages at most this many too. */
export const AGENDAS_LISTED = 50;
export const CLOSED_LISTED = 20;

/** The summary columns of one agenda row (see {@link planAgendasOf}). */
export interface SummaryRow {
  readonly id: number;
  readonly title: string;
  readonly state: string;
  readonly waiting: string;
  readonly urgency: number;
  readonly raised_at: string;
  readonly snoozed_until: string | null;
  readonly action: AgendaSummary['action'];
  /** When it ended, or null while it is open. */
  readonly closed_at: string | null;
  /** Why it closed without an answer, or null. */
  readonly close_reason: CloseReason | null;
  /** When its document was last written (a rewrite, a new round). */
  readonly changed_at: string;
  /** The ferret whose item it is, when that is not the topic's lead. */
  readonly theirs: string | null;
}

/** The later of two instants (an empty one is no instant): ISO instants of one clock order as text. */
export const later = (left: string, right: string): string => (left >= right ? left : right);

/** The two pages a topic read lists, read together with it: the open agendas, then the latest closed ones (each with one more row, to say there is a next). */
export const listPlans = (topic: number) => [
  planAgendasOf(topic, 'open', AGENDAS_LISTED + 1),
  planAgendasOf(topic, 'closed', CLOSED_LISTED + 1),
];
export const noDocument = (id: number): AskRefusedError =>
  new AskRefusedError(`ask A${id} has no document: it is not one of the two objects`, 'invalid');
/** The two leads of a finished item's words. An agenda object writes no version row, so the older kind's mark (finished in the newest version row) has nowhere to live: for tonight the lead is the mark. It is forgeable by typing it, which only ever protects the item; a lasting mark is a stored shape and comes with the next piece. */
export const FINISHED_LEAD = 'Finished: ';
export const UNANSWERED_LEAD = 'You did not answer this: ';
/** What a long result ends with when its line is cut: every word is in the item's page "What came out". */
export const RESULT_TAIL = '… The rest is in the tab What came out.';

export const mark = (id: number): ChangeMark => ({ entity: 'ask', id: idText(id), tombstone: false });
/** A verify-pending mark no earlier mark has: the instant plus a random suffix (two marks in one millisecond differ). */
export const newMark = (at: string): string => `${at}#${randomUUID()}`;

export const numberOf = (ref: string): number => {
  const parsed = AskIdSchema.safeParse(ref);
  if (!parsed.success) throw new AskNotFoundError(ref);
  return idNumber(parsed.data);
};

export type Who = { readonly raisedBy: 'human' | 'agent' | 'daemon'; readonly from?: string };
/** Who a write is by: the owner, a ferret a transport carried (its own agenda), or a plugin as itself. */
export const whoOf = (by: string, caller: string): Who =>
  isOwner(by) ? { raisedBy: 'human' } : by !== caller ? { raisedBy: 'agent', from: by } : { raisedBy: 'daemon' };

/** How a closed agenda ended: with the owner's reply, or without one (dismissed by the owner, or withdrawn by its writer). */
export function closedAsOf(row: AskDb): AgendaClosedAs | undefined {
  if (row.state === 'open') return undefined;
  if (row.answer_json === null) return 'dismissed';
  return (JSON.parse(row.answer_json) as { effect?: string }).effect === 'dismiss' ? 'dismissed' : 'answered';
}

export interface StoredAgenda {
  readonly whereWeAre: string;
  readonly rounds: readonly AgendaRound[];
  readonly links: AgendaRead['agenda']['links'];
  /** Present only on an agenda written as an item: the new shape beside the plain one above. */
  readonly page?: ItemPage;
}

/** What a creation carries beyond its words: a raise key, a topic to wake, and a ferret's near check (its sentence when a near one is open, and the reason it is a different one). */
export interface CreateOptions {
  /** It is the yes to a thing: it stands on the open item of this ferret, or else of one of `also`, that shows it (`hung/statements.ts`); `inner`: nowhere else. */
  readonly offer?:
    | {
        readonly ferret: string;
        readonly also: readonly string[];
        readonly kind: string;
        readonly thing: string;
        readonly inner: boolean;
      }
    | undefined;
  /** The ferret whose work it is about, where a part of the program raises it. */
  readonly about?: string | undefined;
  readonly wake?: number | undefined;
  readonly raiseKey?: string | undefined;
  readonly near?: {
    readonly reason: string | undefined;
    readonly sentence: () => Promise<string | undefined>;
    /** What else is compared with it besides the writer's own items: the topic an agenda is on. Creates on it go one at a time. */
    readonly scope?: string;
  };
  /** It is made standing with an open item of another ferret, or not at all (`same-as.ts`). A refusal is thrown before anything is written. */
  readonly standing?: (made: { readonly id: number; readonly write: ObjectWrite; readonly at: string }) => Promise<{
    readonly statements: readonly Statement[];
    readonly touched: readonly number[];
    readonly joined: JoinedAtOnce;
    readonly tell?: (() => Promise<void>) | undefined;
  }>;
  /** The caller already holds this ferret's create queue (an item with a new topic compares and writes both inside it): do not queue again. */
  readonly queued?: boolean;
}

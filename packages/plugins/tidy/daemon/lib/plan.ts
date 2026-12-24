/**
 * TIDY — the one decision behind `fy tidy`: which of a ferret's own tasks to drop, which of its own asks to close, and
 * what to keep and why. Copied from today's `lib/tidy/plan.ts`.
 *
 * Pure. The service gathers the facts; this decides, so a dry run, the real run and the tests share one rule and
 * nothing here can write.
 *
 * A task is dropped only when it is the ferret's own errand on a board nobody switched on: the task is the ferret's
 * (owner or assignee), still open, asked by an agent, on a board that is off, assigned to no other live ferret and not
 * waiting at a gate on the owner. An ask is closed only when it is the ferret's own, raised by it, and only tracks
 * work; anything that asks the owner something is listed and left.
 *
 * What 5.0 changed: a task never asks (#1552), so an ask no longer carries a task link; `card-dropped` is therefore
 * never produced here, though the code stays in the wire. An ask is "being answered" once it is `answered` and not yet
 * closed, which is where today's pending-reply and undelivered flags ended up.
 */
import type { AskKind, RaisedBy } from '@ferretry/core-asks/contract/v2';
import type { TidyClose, TidyDrop, TidyKeep, TidyPlan } from '../../contract/index.ts';

/** What the decision needs to know about one task. */
export interface TidyTaskFact {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly owner: string;
  /** The ferret doing it; `null` means the owner ferret is. */
  readonly assignee: string | null;
  readonly askedBy: 'person' | 'agent';
}

/** What the decision needs to know about one ask. */
export interface TidyAskFact {
  readonly id: string;
  readonly subject: string;
  readonly kind: AskKind;
  readonly raisedBy: RaisedBy;
  /** The ferret the ask is from; `find({ in: 'ferret:<me>' })` also returns other ferrets' asks about this one. */
  readonly from: string | undefined;
  /** `answered`: the owner has answered and the answer is not applied yet. */
  readonly state: 'open' | 'answered';
  /** The ferret finished it (`done --result`) and it waits for the owner's Got it: the daemon wrote that into its last version. */
  readonly finished?: boolean;
}

export interface TidyFacts {
  readonly ferret: string;
  readonly helper: boolean;
  readonly cards: readonly TidyTaskFact[];
  /** The projects whose board switch is on. An unreadable switch is off, so it is not in this set. */
  readonly boardsOn: ReadonlySet<string>;
  /** Ferrets still running, waiting or starting, not stopped. */
  readonly liveFerrets: ReadonlySet<string>;
  /** Tasks an open gate ask waits on the owner for. */
  readonly gateCards: ReadonlySet<string>;
  /** The caller's own asks, open or answered. */
  readonly asks: readonly TidyAskFact[];
}

type TaskKeep = Extract<TidyKeep, { kind: 'card' }>;
type AskKeep = Extract<TidyKeep, { kind: 'ask' }>;

const effectiveAssignee = (task: TidyTaskFact): string => task.assignee ?? task.owner;

/** The first reason a task must stay, or `undefined` when it is the ferret's own unwanted task. */
const taskKeep = (task: TidyTaskFact, facts: TidyFacts): TaskKeep | undefined => {
  const keep = (code: TaskKeep['code'], why: string): TaskKeep => ({
    kind: 'card',
    id: task.id,
    title: task.title,
    code,
    why,
  });
  if (task.askedBy === 'person') return keep('owner-asked', 'the owner asked for it');
  if (facts.boardsOn.has(task.project)) return keep('board-on', 'the board is on, so the task is wanted');
  const doing = effectiveAssignee(task);
  if (doing !== facts.ferret && facts.liveFerrets.has(doing))
    return keep('assigned-to-live-ferret', `${doing} is still working it`);
  if (facts.gateCards.has(task.id)) return keep('waiting-at-gate', 'it waits at a gate on the owner');
  return undefined;
};

/** Whether an ask wants the owner to decide something (anything but a notice or a plain work-tracking task). */
const asksOwner = (ask: TidyAskFact): boolean => ask.kind !== 'notice' && ask.kind !== 'task';

const closes = (ask: TidyAskFact, code: TidyClose['code'], why: string): TidyClose => ({
  id: ask.id as TidyClose['id'],
  subject: ask.subject,
  code,
  why,
});

const keepsAsk = (ask: TidyAskFact, code: AskKeep['code'], why: string): TidyKeep => ({
  kind: 'ask',
  id: ask.id as AskKeep['id'],
  title: ask.subject,
  code,
  why,
});

type AskVerdict = { readonly close: TidyClose } | { readonly keep: TidyKeep };

const judgeAsk = (ask: TidyAskFact, ferret: string): AskVerdict => {
  if (ask.raisedBy === 'daemon')
    return { keep: keepsAsk(ask, 'gate', 'the daemon raised it for a task gate; the owner answers it') };
  if (ask.raisedBy !== 'agent' || ask.from !== ferret)
    return { keep: keepsAsk(ask, 'not-yours', 'you did not raise it') };
  if (ask.state === 'answered') return { keep: keepsAsk(ask, 'owner-replying', 'the owner is answering it now') };
  if (ask.finished === true)
    return { keep: keepsAsk(ask, 'finished', 'it is finished and waits for the owner’s Got it') };
  if (asksOwner(ask))
    return {
      keep: keepsAsk(ask, 'needs-owner', `it asks the owner; close it by hand with fy ask (${ask.id})`),
    };
  if (ask.kind === 'notice') return { close: closes(ask, 'notice', 'it only informs; nothing to decide') };
  return { close: closes(ask, 'status-only', 'it asks no question and offers no choice; it only tracks work') };
};

/** Decide a ferret's tidy. Tasks and asks are independent lists; a helper's plan has no tasks. */
export const planTidy = (facts: TidyFacts): TidyPlan => {
  const keep: TidyKeep[] = [];
  const drop: TidyDrop[] = [];
  const candidates = facts.helper
    ? []
    : facts.cards.filter(task => task.owner === facts.ferret || task.assignee === facts.ferret);
  for (const task of candidates) {
    const reason = taskKeep(task, facts);
    if (reason === undefined)
      drop.push({
        id: task.id,
        title: task.title,
        why: 'the board is off and nobody but you asked for it',
      });
    else keep.push(reason);
  }
  const close: TidyClose[] = [];
  for (const ask of facts.asks) {
    const verdict = judgeAsk(ask, facts.ferret);
    if ('close' in verdict) close.push(verdict.close);
    else keep.push(verdict.keep);
  }
  return { ferret: facts.ferret as TidyPlan['ferret'], helper: facts.helper, drop, close, keep };
};

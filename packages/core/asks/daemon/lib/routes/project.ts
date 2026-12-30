import type {
  AgendaAsk,
  AgendaItem,
  AgendaKind,
  AgendaListSnapshot,
  AgendaResponse,
  AgendaSnapshot,
  ResolvedAgendaItem,
} from '../../../contract/snapshot/agenda.ts';
import { AGENDA_SCHEMA_VERSION } from '../../../contract/snapshot/agenda.ts';
import { type AskKind, isRightQuestion } from '../../../contract/v2/index.ts';
import type { AskDb } from '../store/rows.ts';

/**
 * The per-ferret agenda routes' projection: one ask row of `asks.sqlite` becomes the item the app and `fy agenda` already read
 * (the v4 snapshot, kept until G1). PURE: no clock, no store, nothing that can fail but a row that was never valid.
 *
 * What is NOT carried, on purpose: the raise key (a plugin's own bookkeeping; the one exception is the Vault's input request id,
 * below), another plugin's wording of its source, and anything a v2 ask has no place for (steps, task asks, confirmations).
 */

/** The kinds as the snapshot names them (`notice` is the snapshot's `info`; `choice` keeps its name). */
const KIND: Readonly<Record<AskKind, AgendaKind>> = {
  task: 'task',
  yesno: 'yesno',
  permission: 'permission',
  choice: 'choice',
  review: 'review',
  notice: 'info',
  reply: 'reply',
  form: 'form',
  input: 'input',
  // Never reached: the per-ferret board holds neither object (`planBoard` leaves them out; their own routes read them).
  topic: 'info',
  agenda: 'reply',
};

/** The ask an item of that kind carries; `undefined` for a notice and an input (neither has one). */
function askOf(row: AskDb): AgendaAsk | undefined {
  switch (row.kind) {
    case 'yesno':
      return { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] };
    case 'permission':
      return { kind: 'permission' };
    case 'choice': {
      const options =
        row.options_json === null ? [] : (JSON.parse(row.options_json) as { label: string; description?: string }[]);
      return { kind: 'multiple-choice', options } as AgendaAsk;
    }
    case 'review':
      return { kind: 'answer-review' };
    case 'reply':
    case 'form':
      return { kind: 'open-question' };
    case 'task':
      return { kind: 'task' };
    default:
      return undefined;
  }
}

/** `vault.input:<32 hex>` then an optional `:<generation>`: the Vault's input request an `input` card presents. */
const INPUT_KEY = /^vault\.input:([0-9a-f]{32})(?::[0-9]+)?$/u;

/** The input request a card presents: only the Vault's own card, by its own raise key; never read from words. */
export function inputRequestOf(row: Pick<AskDb, 'kind' | 'raiser' | 'raise_key'>): string | undefined {
  if (row.kind !== 'input' || row.raiser !== 'vault' || row.raise_key === null) return undefined;
  return INPUT_KEY.exec(row.raise_key)?.[1];
}

const DEFAULT_HOW = 'Open the ask and answer it.';

/**
 * Where the app still tells a standing daemon task from any other (`standing:` makes a task with no steps the cancel card): a
 * daemon's keyed task or notice reads as a standing one. A keyed ask of anyone else, and every other kind, has no source ref.
 */
const sourceRefOf = (row: Pick<AskDb, 'kind' | 'raised_by' | 'raiser' | 'raise_key'>): string | null =>
  row.raised_by === 'daemon' && row.raise_key !== null && (row.kind === 'task' || row.kind === 'notice')
    ? `standing:${row.raiser}:${row.raise_key}`.slice(0, 256)
    : null;

/** The part of an item both its open and its closed form share. */
function baseOf(row: AskDb) {
  const ask = askOf(row);
  const fields = row.fields_json === null ? undefined : (JSON.parse(row.fields_json) as unknown[]);
  const request = inputRequestOf(row);
  const common = {
    id: `A${row.id}`,
    source: 'agent-raised' as const,
    sourceRef: sourceRefOf(row),
    subject: row.title,
    why: row.why,
    context: row.context,
    waitingSince: row.raised_at,
    howToResolve: row.how_to_resolve ?? DEFAULT_HOW,
    kind: KIND[row.kind],
    ...(ask === undefined ? {} : { ask }),
    ...(fields === undefined ? {} : { fields }),
    ...(row.kind === 'notice' ? { notice: true as const } : {}),
    ...(request === undefined ? {} : { input: { requestId: request } }),
    // Left out at version 1, but never of a question for a right: its yes must name the version, and a page can only repeat what it was sent.
    ...(row.version > 1 || isRightQuestion({ raiser: row.raiser, raiseKey: row.raise_key })
      ? { askVersion: row.version }
      : {}),
    ...(row.about_kind === 'task' && row.about_ref !== null ? { task: { id: row.about_ref } } : {}),
  };
  if (row.raised_by === 'agent' && row.from_ferret !== null)
    return { ...common, raisedBy: 'agent' as const, raisedBySession: row.from_ferret, raisedByName: null };
  if (row.raised_by === 'human')
    return { ...common, raisedBy: 'human' as const, raisedBySession: null, raisedByName: null };
  return { ...common, raisedBy: 'daemon' as const, raisedBySession: null, raisedByName: null };
}

/** An open ask as an active item. A snoozed ask is parked; one resting on its ferret waits on it. */
export function itemOf(row: AskDb, now: string): AgendaItem {
  const base = baseOf(row);
  const snoozed = row.snoozed_until !== null && row.snoozed_until > now;
  return {
    ...base,
    ...(snoozed
      ? { parked: { reason: 'snoozed' as const, at: row.raised_at, until: row.snoozed_until as string } }
      : {}),
    ...(!snoozed && row.waiting === 'ferret'
      ? { waitingOn: 'ferret' as const, askedAt: row.raised_at, waitingFor: 'info' as const }
      : {}),
  } as AgendaItem;
}

/** The stored answer as the response the snapshot names; `undefined` when it carries no choice (done, dismiss, needs-info). */
export function responseOf(row: Pick<AskDb, 'kind' | 'answer_json'>): AgendaResponse | undefined {
  if (row.answer_json === null) return undefined;
  const answer = JSON.parse(row.answer_json) as {
    effect: string;
    choice?: string;
    text?: string;
    values?: Record<string, string | string[]>;
  };
  if (answer.effect === 'approve' || answer.effect === 'reject')
    return row.kind === 'permission' ? { kind: 'permission', decision: answer.effect } : undefined;
  if (answer.effect === 'choose')
    return answer.choice === undefined
      ? undefined
      : row.kind === 'choice' || row.kind === 'yesno'
        ? { kind: 'multiple-choice', choice: answer.choice }
        : undefined;
  if (answer.effect === 'good') return row.kind === 'review' ? { kind: 'answer-review', verdict: 'good' } : undefined;
  if (answer.effect === 'clarify' && answer.text !== undefined) {
    if (row.kind === 'review') return { kind: 'answer-review', verdict: 'clarify', clarification: answer.text };
    if (row.kind === 'reply' || row.kind === 'form') return { kind: 'open-question', answer: answer.text };
    return undefined;
  }
  if (row.kind === 'form' && answer.values !== undefined) {
    const answers = Object.entries(answer.values).map(([id, picked]) => ({ id, picked }));
    return answers.length === 0 ? undefined : { kind: 'form', answers };
  }
  return undefined;
}

/** Who dismissed each ask, by ask id: the `by` of its `dismiss` act (see `AsksService.dismissers`). */
export type Dismissers = ReadonlyMap<number, string>;

const isOwnerActor = (who: string): boolean => who === 'host' || who.startsWith('device:');

/**
 * A closed ask (answered or dismissed, or archived after either) as a resolved item. `dismissers` says who
 * cleared a dismissed ask: the owner's own act is a human's, a lead's is its ferret's (never the owner's), and an ask closed with
 * no act at all was closed by its raiser.
 */
export function resolvedOf(row: AskDb, dismissers?: Dismissers, notes?: Dismissers): ResolvedAgendaItem {
  const base = baseOf(row);
  // An archived ask keeps how it closed: it is done only when it carries the owner's (or a lead's) answer.
  const done = row.state === 'answered' || (row.state === 'archived' && row.answered_by !== null);
  const resolvedAt = row.closed_at ?? row.raised_at;
  // Who ended it: the owner's own act is a human's; an answer a lead gave is its ferret's; otherwise the raiser withdrew it.
  const answeredBy = row.answered_by;
  const owner = answeredBy === null || answeredBy === 'host' || answeredBy.startsWith('device:');
  const dismisser =
    row.close_reason === 'dismissed' || row.close_reason === 'withdrawn' ? dismissers?.get(row.id) : undefined;
  const raiserEnded =
    base.raisedBy === 'agent'
      ? { resolvedBy: 'agent' as const, resolvedBySession: base.raisedBySession, resolvedByName: null }
      : base.raisedBy === 'human'
        ? { resolvedBy: 'human' as const, resolvedBySession: null, resolvedByName: null }
        : { resolvedBy: 'daemon' as const, resolvedBySession: null, resolvedByName: null };
  const by =
    done && !owner
      ? { resolvedBy: 'agent' as const, resolvedBySession: answeredBy, resolvedByName: null }
      : done
        ? { resolvedBy: 'human' as const, resolvedBySession: null, resolvedByName: null }
        : dismisser === undefined
          ? raiserEnded
          : isOwnerActor(dismisser)
            ? { resolvedBy: 'human' as const, resolvedBySession: null, resolvedByName: null }
            : { resolvedBy: 'agent' as const, resolvedBySession: dismisser, resolvedByName: null };
  const response = done ? responseOf(row) : undefined;
  return {
    ...base,
    resolvedAt,
    resolutionNote: notes?.get(row.id) ?? null,
    disposition: done ? 'done' : 'dismissed',
    ...(response === undefined ? {} : { response }),
    ...by,
  } as ResolvedAgendaItem;
}

/** The board of one ferret: its open asks, then what it has had answered or dismissed (newest first), as one snapshot. */
export function snapshotOf(
  ferret: string,
  open: readonly AskDb[],
  closed: readonly AskDb[],
  now: string,
  updatedAt: string,
  dismissers?: Dismissers,
  notes?: Dismissers,
): AgendaSnapshot & AgendaListSnapshot {
  const items = open.map(row => itemOf(row, now));
  return {
    v: AGENDA_SCHEMA_VERSION,
    sessionId: ferret,
    items,
    resolved: closed.map(row => resolvedOf(row, dismissers, notes)),
    count: items.length,
    parseErrors: 0,
    updatedAt,
  } as AgendaSnapshot & AgendaListSnapshot;
}

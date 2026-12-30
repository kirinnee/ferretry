import type { AskFull, AskRow } from '@ferretry/core-asks/contract/v2';
import { type AskItem, INPUT_LIST_WHY, inputListSubject } from '@ferretry/core-asks/contract/v2';

/**
 * A v1-shaped item built from a v2 row or ask (C6, PLAN §13). The roll-up and the machine agenda keep their response
 * SCHEMAS until G1 reads v2 directly, so each item is filled from what v2 holds.
 *
 * LOST on purpose: revisions, history, conversation, stages, steps, answers' wording, links, and a form's fields (a form
 * reads as a to-do). `why` of a row-built item is the row's 200-character summary (or its title). Every id is the
 * machine-wide `A<n>`.
 */
const ask = (row: Pick<AskRow, 'type'> & { options?: AskFull['options'] }): AskItem['ask'] => {
  switch (row.type) {
    case 'permission':
      return { kind: 'permission' };
    case 'review':
      return { kind: 'answer-review' };
    case 'reply':
      return { kind: 'open-question' };
    case 'yesno':
      return { kind: 'multiple-choice', options: [{ label: 'Yes' }, { label: 'No' }] };
    case 'choice':
      return row.options !== undefined && row.options.length >= 2
        ? {
            kind: 'multiple-choice',
            options: row.options.map(option => ({
              label: option.label,
              ...(option.description === undefined ? {} : { description: option.description }),
            })),
          }
        : { kind: 'task' };
    case 'notice':
      return undefined;
    default:
      return { kind: 'task' };
  }
};

const KIND: Record<AskRow['type'], string> = {
  task: 'task',
  yesno: 'yesno',
  permission: 'permission',
  choice: 'choice',
  review: 'review',
  notice: 'info',
  reply: 'reply',
  form: 'task',
  input: 'task',
  topic: 'info',
  agenda: 'reply',
};

/** The open item an ask reads as. `why` is the full ask's, or the row's summary. */
export function wireItem(row: AskRow, full?: AskFull): AskItem {
  const secret = row.type === 'input';
  const asked = ask({ type: row.type, options: full?.options });
  const base = {
    id: row.id,
    source: 'agent-raised',
    sourceRef: null,
    // An input ask names a secret's target in its words: a list never carries them (relay-protocol §14), only the fixed sentences.
    subject: secret ? inputListSubject(row.title) : row.title,
    why: secret ? INPUT_LIST_WHY : (full?.why ?? row.summary ?? row.title),
    howToResolve: secret ? 'Open it in the agenda.' : (full?.howToResolve ?? 'Open it in the agenda.'),
    waitingSince: row.at,
    kind: KIND[row.type],
    ...(asked === undefined ? { notice: true } : { ask: asked }),
    ...(full?.context === undefined || secret ? {} : { context: full.context }),
    ...(row.waiting === 'snoozed' && row.snoozedUntil !== undefined
      ? { parked: { reason: 'snoozed', at: row.at, until: row.snoozedUntil } }
      : row.waiting === 'ferret'
        ? { waitingOn: 'ferret', askedAt: row.at }
        : {}),
  };
  return (
    row.raisedBy === 'agent'
      ? { ...base, raisedBy: 'agent', raisedBySession: row.from ?? 'unknown', raisedByName: null }
      : { ...base, raisedBy: row.raisedBy, raisedBySession: null, raisedByName: null }
  ) as AskItem;
}

/** A closed ask as the board's `resolved` list carries it. */
export function wireResolved(row: AskRow, full?: AskFull): AskItem & Record<string, unknown> {
  const done = row.state === 'answered' || (row.state === 'archived' && full?.answer !== undefined);
  return {
    ...wireItem(row, full),
    resolvedAt: full?.closedAt ?? row.at,
    resolutionNote: null,
    resolvedBy: 'human',
    resolvedBySession: null,
    resolvedByName: null,
    disposition: done ? 'done' : 'dismissed',
  } as AskItem & Record<string, unknown>;
}

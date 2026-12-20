import type { ProjectHistoryEntry } from '../../../contract/index.ts';

export const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const actor = { kind: 'ferret', name: 'lead', ferret: 'lead' } as const;

/** A stored event as the database holds it (its `data`). */
export const created = (seq: number, at: string, laneId = 'todo') => ({
  seq,
  at,
  actor,
  type: 'created' as const,
  laneId,
});

export const moved = (seq: number, at: string, from: string, to: string) => ({
  seq,
  at,
  actor,
  type: 'moved' as const,
  from,
  to,
  backward: false,
  reason: null,
});

/** One row as the history read answers it. */
export const row = (
  task: string,
  seq: number,
  at: string,
  event: object = created(seq, at),
  title = `title of ${task}`,
) => ({
  task,
  title,
  at,
  seq,
  data: JSON.stringify(event),
});

/** An entry as a page carries it. */
export const entry = (task: string, seq: number, at: string): ProjectHistoryEntry => ({
  task,
  title: `title of ${task}`,
  at,
  event: created(seq, at),
  text: 'created in todo',
});

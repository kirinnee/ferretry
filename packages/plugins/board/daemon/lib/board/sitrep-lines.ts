import type { SitrepLine } from '@ferretry/core-ferrets/contract';
import { type TaskView, workLaneName } from '../../../contract/index.ts';
import { prHistory } from '../../../contract/pr-selection.ts';
import { ownNoteLine } from './own-note-line.ts';
import { prOf } from './task-pr.ts';

/** What the board adds to a ferret's sitrep: one line per task it holds (what it does now, its lane, its pull request), and its own note. */
export const sitrepLines = (ferret: string, held: readonly TaskView[]): SitrepLine[] => {
  if (held.length === 0) return [];
  const note = ownNoteLine(ferret, held);
  const tasks = held.map(task => {
    const pr = prOf(prHistory(task));
    return {
      kind: 'card' as const,
      text: `${task.title}${task.progress?.now ? `: ${task.progress.now}` : ''}`,
      ref: `&${task.id}`,
      lane: workLaneName(task.laneId),
      ...(pr === undefined ? {} : { pr }),
    };
  });
  return note === undefined ? tasks : [...tasks, note];
};

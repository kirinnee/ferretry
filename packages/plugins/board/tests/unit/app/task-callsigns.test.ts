import { expect, it } from 'bun:test';
import { ferretNamer, taskFerretNamer } from '../../../app/lib/board-present.ts';
import { historyRows } from '../../../app/lib/board-detail.ts';
import { boardTask, CHILD } from './board-support.ts';

it('keeps a finished helper’s recorded callsign on the task and its history after it leaves the live roster', () => {
  const task = boardTask('F1', {
    assignee: CHILD,
    history: [
      {
        seq: 1,
        at: '2026-08-01T09:00:00.000Z',
        actor: { kind: 'ferret', name: 'cyd', ferret: CHILD },
        type: 'created',
        laneId: 'new',
      },
    ],
  });
  const names = taskFerretNamer(task, ferretNamer(new Map()));
  expect(names(CHILD)).toBe('Cyd');
  expect(names('missing-session')).toBe(ferretNamer(new Map())('missing-session'));
  expect(taskFerretNamer(task, ferretNamer(new Map([[CHILD, 'bo']])))(CHILD)).toBe('Bo');
  expect(historyRows(task.history, names)[0]?.actor).toBe('Cyd');
});

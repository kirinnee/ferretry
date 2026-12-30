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

it('says in the history that a result was left to be read, and who read it', () => {
  const event = (seq: number, type: string, actor: object, kind = 'unread-result') => ({
    ...{ seq, at: '2026-08-01T10:00:00.000Z', actor, type, kind, reason: 'x' },
  });
  const rows = historyRows(
    [
      event(1, 'blocked', { kind: 'daemon' }),
      event(2, 'unblocked', { kind: 'daemon' }),
      event(3, 'unblocked', { kind: 'owner' }),
      event(4, 'blocked', { kind: 'daemon' }, 'event'),
      event(5, 'unblocked', { kind: 'owner' }, 'event'),
    ] as never,
    ferretNamer(new Map()),
  );
  expect(rows.map(row => row.text).toSorted()).toEqual(
    [
      'left something for you to read',
      'took it off what you have to read',
      'read it',
      'blocked',
      'unblocked',
    ].toSorted(),
  );
});

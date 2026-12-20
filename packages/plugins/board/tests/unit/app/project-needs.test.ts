import { describe, expect, test } from 'bun:test';
import {
  boardNeed,
  ownerAsksOf,
  projectFerretIds,
  standingFor,
  withoutStanding,
} from '../../../app/lib/project-needs.ts';
import { agendaOf, boardTask } from './board-support.ts';

const TO = {
  task: (id: string) => `/task/${id}`,
  ask: (ask: { ferret: string; id: string }) => `/ask/${ask.ferret}/${ask.id}`,
  agenda: '/agenda',
  lane: '/lane',
};
describe('the owner’s asks of a project, read from each ferret’s own agenda', () => {
  test('keeps the open asks on the owner’s turn; one in discussion, a snoozed one and a notice never count', () => {
    const asks = ownerAsksOf(
      'f1',
      agendaOf(
        { id: 'A1' },
        { id: 'A2', waitingOn: 'ferret', askedAt: '2026-12-20T09:06:00.000Z' },
        { id: 'A3', parked: { reason: 'replied', at: '2026-12-20T09:07:00.000Z' } },
        { id: 'A4', kind: 'info' },
      ),
    );
    expect(asks).toEqual([{ ferret: 'f1', id: 'A1' }]);
    expect(() => ownerAsksOf('f1', null)).toThrow();
  });

  test('says which ferrets work in a project, and drops the asks a counted task already stands for', () => {
    const ferrets = projectFerretIds(
      [{ id: 'f1', projectId: 'p' }, { id: 'f2', projectId: 'other' }, { id: 'f3' }],
      'p',
    );
    expect([...ferrets]).toEqual(['f1']);
    const standing = standingFor([boardTask('F1', { openAsks: [{ ferret: 'f1', id: 'A1' }] })]);
    const asks = [
      { ferret: 'f1', id: 'A1' },
      { ferret: 'f1', id: 'A2' },
    ];
    expect(withoutStanding(asks, standing)).toEqual([{ ferret: 'f1', id: 'A2' }]);
  });
});

describe('the strip’s reading for the board', () => {
  const tasks = (total: number, first?: string) => ({ status: 'ready' as const, value: { total, first } });
  const asks = (...ids: string[]) => ({ status: 'ready' as const, value: ids.map(id => ({ ferret: 'f1', id })) });

  test('is loading until both halves answered', () => {
    expect(boardNeed({ status: 'loading' }, asks(), TO)).toEqual({ state: 'loading' });
    expect(boardNeed(tasks(0), { status: 'loading' }, TO)).toEqual({ state: 'loading' });
  });

  test('is ready, zero included, and opens the one thing there is', () => {
    expect(boardNeed(tasks(0), asks(), TO)).toEqual({ state: 'ready', need: { count: 0, to: '/lane' } });
    expect(boardNeed(tasks(1, 'F1'), asks(), TO)).toEqual({ state: 'ready', need: { count: 1, to: '/task/F1' } });
    expect(boardNeed(tasks(0), asks('A1'), TO)).toEqual({ state: 'ready', need: { count: 1, to: '/ask/f1/A1' } });
  });

  test('counts tasks and asks together; several tasks open the lane, any ask among several opens the Agenda', () => {
    expect(boardNeed(tasks(2, 'F1'), asks(), TO)).toEqual({ state: 'ready', need: { count: 2, to: '/lane' } });
    expect(boardNeed(tasks(1, 'F1'), asks('A1'), TO)).toEqual({ state: 'ready', need: { count: 2, to: '/agenda' } });
    expect(boardNeed(tasks(0), asks('A1', 'A2'), TO)).toEqual({ state: 'ready', need: { count: 2, to: '/agenda' } });
  });

  test('leaves the asks out (tasks alone) when the Agenda is off for this device', () => {
    expect(boardNeed(tasks(1, 'F1'), { status: 'off' }, TO)).toEqual({
      state: 'ready',
      need: { count: 1, to: '/task/F1' },
    });
  });

  test('is failed, never ready and zero, when either read failed, beside the last it knew', () => {
    expect(boardNeed({ status: 'failed' }, asks(), TO)).toEqual({ state: 'failed' });
    expect(boardNeed(tasks(1, 'F1'), { status: 'failed' }, TO)).toEqual({ state: 'failed' });
    expect(boardNeed({ status: 'failed', last: { total: 2, first: 'F1' } }, asks('A1'), TO)).toEqual({
      state: 'failed',
      last: { count: 3, to: '/agenda' },
    });
    expect(boardNeed(tasks(0), { status: 'failed', last: [{ ferret: 'f1', id: 'A1' }] }, TO)).toEqual({
      state: 'failed',
      last: { count: 1, to: '/ask/f1/A1' },
    });
  });
});

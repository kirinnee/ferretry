import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { roundsByHand, startsItsRounds } from '../../../daemon/lib/work/rounds-by-hand.ts';

const task = (over: { kind?: string; size?: string; quick?: boolean; assignee?: string | null } = {}): Task =>
  ({
    id: 'F12',
    owner: 'lanie-1',
    assignee: over.assignee ?? null,
    work: {
      kind: over.kind ?? 'make',
      stage: 'work',
      triage: { size: over.size ?? 'small', ...(over.quick === true ? { quick: true } : {}) },
    },
  }) as never;

describe('who is told to start the rounds after the owner’s yes', () => {
  test('the ferret that holds a make task: its owner, also when it is written there as the holder', () => {
    expect(startsItsRounds(task())).toBe(true);
    expect(startsItsRounds(task({ assignee: 'lanie-1' }))).toBe(true);
  });

  test('also for a tiny task without the quick mark: it may carry a high risk', () => {
    expect(startsItsRounds(task({ size: 'tiny' }))).toBe(true);
  });

  test('not for a quick task, not for another kind, and not when another ferret holds it: Loops would refuse', () => {
    expect(startsItsRounds(task({ quick: true, size: 'tiny' }))).toBe(false);
    for (const kind of ['find-out', 'act', 'watch']) expect(startsItsRounds(task({ kind }))).toBe(false);
    expect(startsItsRounds(task({ assignee: 'other-1' }))).toBe(false);
  });

  test('the words name the step and the command', () => {
    expect(roundsByHand(task())).toStartWith(
      'start the rounds of &F12 and build nothing yourself: fy round start F12 ',
    );
  });
});

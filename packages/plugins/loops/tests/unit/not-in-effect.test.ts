/** The words of the loop limits that still do nothing: ONE warning a file, only for a changed value, the same words everywhere. */
import { describe, expect, test } from 'bun:test';
import { LOOP_CEILING_CONFIG, LOOP_LIMITS_WHAT_HOLDS, LOOP_PROJECTS_CONFIG } from '../../contract/index.ts';

const messageOf = (note: unknown): string =>
  typeof note === 'string' ? note : ((note as { message?: string } | undefined)?.message ?? '');

describe('config/loops.yaml', () => {
  test('one warning names the limits that do nothing and are not at their default, and says what does stop a round', () => {
    const notes =
      LOOP_CEILING_CONFIG.notes?.({ startsPerMinute: 5, queueMax: 10, usdPerDay: 1, concurrentRuns: 2 }) ?? [];
    expect(notes).toHaveLength(1);
    expect(messageOf(notes[0])).toBe(
      `Not in effect yet, so a change does nothing: how many ferrets loops may start in a minute (startsPerMinute); how many runs one loop may keep waiting (queueMax). ${LOOP_LIMITS_WHAT_HOLDS}`,
    );
  });

  test('says nothing for a limit that works, for a default, or for no file', () => {
    expect(
      LOOP_CEILING_CONFIG.notes?.({ startsPerMinute: 2, queueMax: 50, usdPerDay: 1, runsPerDay: 1, concurrentRuns: 1 }),
    ).toEqual([]);
    expect(LOOP_CEILING_CONFIG.notes?.(undefined)).toEqual([]);
  });
});

describe('config/loop-projects/<project>.yaml', () => {
  test('one warning for the limits that do nothing; the money, runs and minutes that work are never named', () => {
    const notes =
      LOOP_PROJECTS_CONFIG.notes?.({
        run: { usd: 1, minutes: 5 },
        perLoop: { maxRuns: 2, usdPerDay: 3 },
        haltAfter: 3,
        usdPerDay: 9,
        concurrentRuns: 1,
      }) ?? [];
    expect(notes).toHaveLength(1);
    // The list of limits, before the sentences that say what DOES stop a round.
    const message = messageOf(notes[0]).split(' Today a round is stopped')[0] ?? '';
    for (const key of ['perLoop.maxRuns', 'haltAfter'] as const) expect(message).toContain(`(${key})`);
    for (const key of [
      'run.usd',
      'run.minutes',
      'concurrentRuns',
      'usdPerDay',
      'perLoop.usdPerDay',
      'selfHalt',
      'perLoop.concurrent',
    ] as const)
      expect(message).not.toContain(`(${key})`);
  });

  test('says nothing when the file names only limits that work', () => {
    expect(
      LOOP_PROJECTS_CONFIG.notes?.({ run: { minutes: 10, usd: 2 }, concurrentRuns: 2, usdPerDay: 5, runsPerDay: 4 }),
    ).toEqual([]);
  });
});

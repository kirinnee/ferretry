/** The words of the loop limits that do nothing yet: ONE warning a file, only for a changed value, the same words everywhere. */
import { describe, expect, test } from 'bun:test';
import { LOOP_CEILING_CONFIG, LOOP_LIMITS_WHAT_HOLDS, LOOP_PROJECTS_CONFIG } from '../../contract/index.ts';

describe('config/loops.yaml', () => {
  test('one warning names every limit that is not at its default, and says what does stop a round', () => {
    const notes = LOOP_CEILING_CONFIG.notes?.({ usdPerDay: 5, runsPerDay: 10, concurrentRuns: 2 }) ?? [];
    expect(notes).toHaveLength(1);
    const [note] = notes;
    expect(typeof note === 'string' ? note : note?.message).toBe(
      `Not in effect yet, so a change does nothing: the dollars all loops together may spend in a day (usdPerDay); how many runs all loops together may start in a day (runsPerDay). ${LOOP_LIMITS_WHAT_HOLDS}`,
    );
  });

  test('says nothing for a file at the defaults, for the key that IS read, or for no file', () => {
    expect(LOOP_CEILING_CONFIG.notes?.({ usdPerDay: 40, concurrentRuns: 1 })).toEqual([]);
    expect(LOOP_CEILING_CONFIG.notes?.(undefined)).toEqual([]);
  });
});

describe('config/loop-projects/<project>.yaml', () => {
  test('one warning for the nested and the top-level limits together; run.minutes and concurrentRuns stay quiet', () => {
    const notes =
      LOOP_PROJECTS_CONFIG.notes?.({
        run: { usd: 1, minutes: 5 },
        perLoop: { maxRuns: 2 },
        haltAfter: 3,
        usdPerDay: 9,
        concurrentRuns: 1,
      }) ?? [];
    expect(notes).toHaveLength(1);
    const [note] = notes;
    // The list of limits, before the sentence that says what DOES stop a round (that one names run.minutes and concurrentRuns on purpose).
    const message =
      (typeof note === 'string' ? note : (note?.message ?? '')).split(' A round you start by hand')[0] ?? '';
    for (const key of ['run.usd', 'perLoop.maxRuns', 'haltAfter', 'usdPerDay'] as const)
      expect(message).toContain(`(${key})`);
    for (const key of ['run.minutes', 'concurrentRuns', 'selfHalt', 'perLoop.concurrent'] as const)
      expect(message).not.toContain(`(${key})`);
  });

  test('says nothing when the file names only the limits that are read', () => {
    expect(LOOP_PROJECTS_CONFIG.notes?.({ run: { minutes: 10 }, concurrentRuns: 2 })).toEqual([]);
  });
});

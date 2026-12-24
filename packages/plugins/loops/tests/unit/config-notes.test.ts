import { describe, expect, test } from 'bun:test';
import { LOOP_CEILING_CONFIG, LOOP_PROJECTS_CONFIG } from '../../contract/config.ts';

/**
 * The loop files name caps that nothing reads yet: only `concurrentRuns` (and a run's minutes) hold task rounds. A yes to
 * "usdPerDay goes up" would otherwise promise a limit that rules nothing, so each file carries the one "not in effect yet" note.
 */
const said = (notes: readonly unknown[] | undefined): string => JSON.stringify(notes ?? []);

describe('loops.yaml: only concurrentRuns is read', () => {
  test('a value that is not the default for one of the four unread caps is named, once', () => {
    const notes =
      LOOP_CEILING_CONFIG.notes?.({ usdPerDay: 100, runsPerDay: 150, startsPerMinute: 9, queueMax: 50 }) ?? [];
    expect(notes).toHaveLength(1);
    expect(said(notes)).toContain('Not in effect yet, so a change does nothing');
    expect(said(notes)).toContain('usdPerDay');
    expect(said(notes)).toContain('startsPerMinute');
    expect(said(notes)).not.toContain('runsPerDay');
    expect(said(notes)).not.toContain('queueMax');
    expect(said(notes)).toContain('concurrentRuns');
  });

  test('concurrentRuns is read, so changing it is never noted; an untouched file says nothing', () => {
    expect(LOOP_CEILING_CONFIG.notes?.({ concurrentRuns: 2 })).toEqual([]);
    expect(LOOP_CEILING_CONFIG.notes?.({})).toEqual([]);
    expect(LOOP_CEILING_CONFIG.notes?.(null)).toEqual([]);
  });
});

describe('loop-projects: only concurrentRuns and run.minutes are read', () => {
  test('the dollar caps and the halting numbers that differ from the default are named, once', () => {
    const notes =
      LOOP_PROJECTS_CONFIG.notes?.({
        run: { minutes: 60, usd: 9 },
        perLoop: { usdPerDay: 5, runsPerDay: 8, maxRuns: 5, concurrent: 3 },
        concurrentRuns: 4,
        haltAfter: 7,
        usdPerDay: 12,
      }) ?? [];
    expect(notes).toHaveLength(1);
    const text = said(notes);
    for (const key of ['run.usd', 'perLoop.concurrent', 'haltAfter', 'usdPerDay']) expect(text).toContain(`(${key})`);
    // The ones at their default, or not named, stay out of the list (run.minutes is read, and only the closing sentence names it).
    for (const key of ['perLoop.runsPerDay', 'selfHalt', 'runsPerDay']) expect(text).not.toContain(`(${key})`);
  });

  test('what is read is never noted: run.minutes and concurrentRuns', () => {
    expect(LOOP_PROJECTS_CONFIG.notes?.({ run: { minutes: 90 }, concurrentRuns: 1 })).toEqual([]);
  });
});

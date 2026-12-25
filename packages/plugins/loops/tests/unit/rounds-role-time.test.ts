/**
 * A builder gets its 90 minutes and a reviewer its 45 (lizzette, 24 Dec 2026: "a real fault for Work"). The runner takes the
 * SMALLER of a role's own time (`ROUND_TIMES`: builder 90, reviewer 45) and the limit adapter's `roleMs`. The adapter used to
 * hand over the project's `run.minutes` even when nobody set it (the schema default, 30), so a builder was stopped at 30 minutes
 * and a reviewer at 30. These tests drive the REAL runner with the REAL limit adapter and a moved clock; the rig's own fake limit
 * (30 minutes) is replaced, because that fake is what hid the fault.
 */
import { describe, expect, test } from 'bun:test';
import { renderSettings } from '../../cli/lib/render.ts';
import { limitsAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { LoopSettings } from '../../daemon/lib/settings.ts';
import {
  DEFAULT_PROJECT_LOOP_SETTINGS,
  PROJECT_SETTINGS_RULES,
  ProjectLoopSettingsSchema,
  type ProjectLoopSettings,
  settingsLoosens,
} from '../../contract/index.ts';
import { HEAD_A } from '../support/rounds-facts.ts';
import { rig, toReviewing } from '../support/rounds-rig.ts';

const min = (n: number): number => n * 60_000;

/** What the daemon reads for a project: no file (`undefined`), or the parsed file (defaults filled in for what it does not name). */
const rigWith = (project: () => ProjectLoopSettings | undefined) =>
  rig(undefined, fakes => {
    fakes.limits = limitsAdapter({
      reconciler: { startGate: async () => ({ open: true as const }) },
      machine: () => undefined,
      project,
    });
  });

const FILES: readonly (readonly [string, () => ProjectLoopSettings | undefined])[] = [
  ['no project file', () => undefined],
  ['a project file that does not name run.minutes', () => ProjectLoopSettingsSchema.parse({ concurrentRuns: 4 })],
];

for (const [name, project] of FILES) {
  describe(`${name}: a role has only its own clock`, () => {
    test('a builder is alive at 31 and at 89 minutes and stopped at 91', async () => {
      const r = await rigWith(project);
      await r.ticks(2);
      const builder = r.fakes.ferretOf(1, 'builder');
      r.fakes.advance(min(31));
      await r.ticks(1);
      expect((await r.round(1))?.missed).toBe(false);
      expect(r.fakes.stopped).not.toContain(builder);
      r.fakes.advance(min(58)); // 89 minutes after its start
      await r.ticks(1);
      expect((await r.round(1))?.missed).toBe(false);
      expect(r.fakes.stopped).not.toContain(builder);
      r.fakes.advance(min(2)); // 91
      await r.ticks(1);
      expect((await r.round(1))?.missed).toBe(true);
      expect(r.fakes.stopped).toContain(builder);
    });

    test('a reviewer is alive at 31 minutes and missed at 46', async () => {
      const r = await rigWith(project);
      await toReviewing(r, HEAD_A);
      r.fakes.advance(min(31));
      await r.ticks(1);
      expect((await r.round(1))?.missed).toBe(false);
      r.fakes.advance(min(15)); // 46
      await r.ticks(1);
      expect((await r.round(1))?.missed).toBe(true);
    });
  });
}

describe('a project file that NAMES run.minutes keeps its number for the rounds', () => {
  test('15 minutes: a builder is alive at 14 and stopped at 16', async () => {
    const r = await rigWith(() => ProjectLoopSettingsSchema.parse({ run: { minutes: 15 } }));
    await r.ticks(2);
    const builder = r.fakes.ferretOf(1, 'builder');
    r.fakes.advance(min(14));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(false);
    r.fakes.advance(min(2));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
    expect(r.fakes.stopped).toContain(builder);
  });

  test('30 minutes NAMED is kept too: a builder is stopped at 31 (the default 30 is not "named")', async () => {
    const r = await rigWith(() => ProjectLoopSettingsSchema.parse({ run: { minutes: 30 } }));
    await r.ticks(2);
    r.fakes.advance(min(31));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });

  test('120 minutes named never makes a role live longer than its own clock: a builder is stopped at 91', async () => {
    const r = await rigWith(() => ProjectLoopSettingsSchema.parse({ run: { minutes: 120 } }));
    await r.ticks(2);
    r.fakes.advance(min(91));
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBe(true);
  });
});

describe('the limit adapter says what it bounds', () => {
  test('a role has its own clock; run.minutes bounds it only where a file names it, and the new keys win', () => {
    const adapter = (project: () => unknown, machine: () => unknown = () => undefined) =>
      limitsAdapter({
        reconciler: { startGate: async () => ({ open: true as const }) },
        machine: machine as never,
        project: project as never,
      });
    const parsed = (written: Record<string, unknown>) => ProjectLoopSettingsSchema.parse(written);
    expect(adapter(() => undefined).roleMs('p', 'builder')).toBe(min(90));
    expect(adapter(() => undefined).roleMs('p', 'reviewer')).toBe(min(45));
    expect(adapter(() => parsed({})).roleMs('p', 'builder')).toBe(min(90));
    expect(adapter(() => parsed({ run: { minutes: 15 } })).roleMs('p', 'builder')).toBe(min(15));
    expect(adapter(() => parsed({ run: { minutes: 30 } })).roleMs('p', 'reviewer')).toBe(min(30));
    expect(adapter(() => parsed({ run: { minutes: 120 } })).roleMs('p', 'builder')).toBe(min(90));
    // a project that names the new key: it is the only clock of that role, run.minutes bounds nothing
    expect(
      adapter(() => parsed({ run: { minutes: 15 }, rounds: { builderMinutes: 120 } })).roleMs('p', 'builder'),
    ).toBe(min(120));
    expect(
      adapter(() => parsed({ run: { minutes: 15 }, rounds: { builderMinutes: 120 } })).roleMs('p', 'reviewer'),
    ).toBe(min(15));
    // the computer's own number is the default of every project that names none
    expect(
      adapter(
        () => undefined,
        () => ({ rounds: { reviewerMinutes: 20 } }),
      ).roleMs('p', 'reviewer'),
    ).toBe(min(20));
  });
});

describe('what a change of run.minutes means for the owner', () => {
  const judged = settingsLoosens(PROJECT_SETTINGS_RULES, DEFAULT_PROJECT_LOOP_SETTINGS);
  const file = (run: { minutes?: number }) => ProjectLoopSettingsSchema.parse({ run });

  test('taking run.minutes out of a file gives a role more time: a loosening, held for the owner', () => {
    expect(judged(file({ minutes: 15 }), file({}))).toEqual(['run.minutes was dropped']);
    expect(judged(file({ minutes: 30 }), file({}))).toEqual(['run.minutes was dropped']);
    // a deleted file is the same as a file without the key
    expect(judged(file({ minutes: 15 }), undefined)).toEqual(['run.minutes was dropped']);
  });

  test('writing a number where none stood is a tightening, and so is lowering one', () => {
    expect(judged(file({}), file({ minutes: 60 }))).toEqual([]);
    expect(judged(file({ minutes: 60 }), file({ minutes: 20 }))).toEqual([]);
    expect(judged(file({ minutes: 20 }), file({ minutes: 60 }))).toEqual(['run.minutes goes up from 20 to 60']);
  });
});

describe('what `fy loop settings` shows for run.minutes', () => {
  const config = (written: Record<string, unknown> | undefined) =>
    ({
      file: () => undefined,
      collection: () => new Map(written === undefined ? [] : [['unfiled', ProjectLoopSettingsSchema.parse(written)]]),
      fileState: () => ({ state: written === undefined ? 'absent' : 'valid', inEffect: true, sentences: [] }),
    }) as never;
  const allow = { may: async () => ({ allowed: true as const }) } as never;

  test('no file, or a file that names none: no 30 in the answer, and the page says it is not set', () => {
    for (const written of [undefined, { concurrentRuns: 4 }]) {
      const answer = new LoopSettings(config(written), allow).read('unfiled');
      expect((answer.settings.run as Record<string, unknown>).minutes).toBeUndefined();
      expect(renderSettings(answer)).toContain(
        'run.minutes: not set (a builder has 90 minutes, a reviewer 45, a repeating loop 30)',
      );
    }
  });

  test('a file that names it: the number as written, 15 or 30, and nothing says "not set"', () => {
    for (const minutes of [15, 30]) {
      const answer = new LoopSettings(config({ run: { minutes } }), allow).read('unfiled');
      expect((answer.settings.run as Record<string, unknown>).minutes).toBe(minutes);
      expect(renderSettings(answer)).not.toContain('not set');
    }
  });
});

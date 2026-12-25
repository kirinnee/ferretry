/** `run.minutes` of a project file: what a change of it means to the owner, and what `fy loop settings` says of it. */
import { describe, expect, test } from 'bun:test';
import { renderSettings } from '../../cli/lib/render.ts';
import { LoopSettings } from '../../daemon/lib/settings.ts';
import {
  DEFAULT_PROJECT_LOOP_SETTINGS,
  PROJECT_SETTINGS_RULES,
  ProjectLoopSettingsSchema,
  settingsLoosens,
} from '../../contract/index.ts';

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

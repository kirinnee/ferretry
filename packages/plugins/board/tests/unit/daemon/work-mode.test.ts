import { describe, expect, test } from 'bun:test';
import { WORK_OFF_REFUSAL } from '../../../daemon/lib/board/work-off.ts';
import { workOnFor } from '../../../daemon/work-mode.ts';

const ferrets = (parents: Record<string, string | undefined>) => ({
  get: async (id: string) => (id in parents ? ({ id, parent: parents[id] } as never) : undefined),
});
const offFor = (...off: string[]) => ({ recorded: async (id: string) => (off.includes(id) ? false : undefined) });

describe('workOnFor', () => {
  test('on until somebody pressed it off', async () => {
    expect(await workOnFor(offFor(), ferrets({ lead: undefined }))('lead')).toBe(true);
  });

  test('a recorded off holds for that ferret only', async () => {
    const on = workOnFor(offFor('lead'), ferrets({ lead: undefined, other: undefined }));
    expect([await on('lead'), await on('other')]).toEqual([false, true]);
  });

  test('a helper follows its lead', async () => {
    expect(await workOnFor(offFor('lead'), ferrets({ lead: undefined, helper: 'lead' }))('helper')).toBe(false);
  });

  test('a helper of a helper follows the lead at the top', async () => {
    const on = workOnFor(offFor('lead'), ferrets({ lead: undefined, helper: 'lead', deeper: 'helper' }));
    expect(await on('deeper')).toBe(false);
  });

  test('a loop in the records ends the walk and counts as on', async () => {
    expect(await workOnFor(offFor(), ferrets({ a: 'b', b: 'a' }))('a')).toBe(true);
  });

  test('a switch that cannot be read counts as on', async () => {
    const broken = {
      recorded: async (): Promise<boolean | undefined> => {
        throw new Error('damaged');
      },
    };
    expect(await workOnFor(broken, ferrets({ lead: undefined }))('lead')).toBe(true);
  });

  test('the refusal says where the words go and what stays', () => {
    expect(WORK_OFF_REFUSAL).toContain('Say it in this chat');
    expect(WORK_OFF_REFUSAL).toContain('tasks you hold stay');
  });
});

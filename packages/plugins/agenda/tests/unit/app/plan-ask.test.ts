import { describe, expect, it } from 'bun:test';
import { findNextPlan } from '../../../app/lib/next-plan.ts';
import {
  isPlanCopy,
  newerThan,
  planAskOf,
  planCanBeApproved,
  type PlanShown,
  planShown,
} from '../../../app/lib/plan-ask.ts';
import { askWorld, full, page, row } from '../../support/app/ask-world.ts';

const PLAN = { kind: 'spec', task: 'F12', version: 4 } as const;
const START: PlanShown = { by: 'panel', seen: undefined };
const seen = (version: number, newest = version) => ({ task: 'F12', version, newest, canApprove: true, whole: true });

describe('which item is the yes to a plan', () => {
  it('is told by who raised it and its key: the task, the version and what of it', () => {
    expect(planAskOf({ raiser: 'board', raiseKey: 'board.spec:F12:v4' })).toEqual(PLAN);
    expect(planAskOf({ raiser: 'board', raiseKey: 'board.spec:F12:v4:after-A9' })).toEqual(PLAN);
    expect(planAskOf({ raiser: 'board', raiseKey: 'board.design:C3:v2' })).toEqual({
      kind: 'design',
      task: 'C3',
      version: 2,
    });
  });

  it('is no other item: another raiser, another question of the Board, a key it cannot read, none', () => {
    for (const ask of [
      { raiser: 'ferret-1', raiseKey: 'board.spec:F12:v4' },
      { raiser: 'board', raiseKey: 'board.autonomy:A7' },
      { raiser: 'board', raiseKey: 'board.spec:F12' },
      { raiser: 'board', raiseKey: 'board.spec:F12:v0' },
      { raiser: 'board' },
      undefined,
    ])
      expect(planAskOf(ask)).toBeUndefined();
  });

  it('knows the pages of its own copy by their ids', () => {
    const own = (id: string) => isPlanCopy({ kind: 'own', id, title: 'x', body: '' });
    expect(['plan', 'plan-2', 'design', 'spec-11'].map(own)).toEqual([true, true, true, true]);
    expect(['plans', 'plan-b', 'notes'].map(own)).toEqual([false, false, false]);
    expect(isPlanCopy({ kind: 'topic', id: 'plan', topicTab: 'plan' })).toBe(false);
  });
});

describe('what stands in the tab, and whether the yes can be pressed', () => {
  it('waits for the panel, then the very version asked about frees the yes', () => {
    expect(planCanBeApproved(PLAN, START, true)).toBe(false);
    const shown = planShown(PLAN, START, seen(4));
    expect(shown.by).toBe('panel');
    expect(planCanBeApproved(PLAN, shown, true)).toBe(true);
  });

  it('shows its own copy where the Board has another version, and never frees the yes when that one is newer', () => {
    const newer = planShown(PLAN, START, seen(5));
    expect(newer).toEqual({ by: 'copy', newest: 5 });
    expect(newerThan(PLAN, newer)).toBe(5);
    expect(planCanBeApproved(PLAN, newer, true)).toBe(false);
    // An older one (a board that is read late) is no reason: the copy is the text asked about.
    const older = planShown(PLAN, START, seen(3));
    expect(older.by).toBe('copy');
    expect(planCanBeApproved(PLAN, older, true)).toBe(true);
  });

  it('a version that comes while it is read takes the yes away, and the text on the screen stays', () => {
    const read = planShown(PLAN, START, seen(4));
    const moved = planShown(PLAN, read, seen(4, 5));
    expect(moved.by).toBe('panel');
    expect(newerThan(PLAN, moved)).toBe(5);
    expect(planCanBeApproved(PLAN, moved, true)).toBe(false);
    // The reader opened the newer text in that view: this item's yes is not for it.
    expect(planCanBeApproved(PLAN, planShown(PLAN, moved, seen(5)), true)).toBe(false);
  });

  it('a Board that cannot show it leaves the copy, and without a copy there is no yes', () => {
    const copy = planShown(PLAN, START, null);
    expect(copy).toEqual({ by: 'copy' });
    expect(planCanBeApproved(PLAN, copy, true)).toBe(true);
    expect(planCanBeApproved(PLAN, copy, false)).toBe(false);
    expect(planShown(PLAN, { by: 'copy', newest: 5 }, null)).toEqual({ by: 'copy', newest: 5 });
  });
});

describe('the item of a design, which holds no text of its own', () => {
  const DESIGN = { kind: 'design', task: 'F12', version: 4 } as const;

  it('stays with the Board’s view when a read fails, first or later; the yes waits for the very version', () => {
    expect(planShown(DESIGN, START, null)).toEqual(START);
    const read = planShown(DESIGN, START, seen(4));
    expect(planCanBeApproved(DESIGN, read, false)).toBe(true);
    const lost = planShown(DESIGN, read, null);
    expect(lost.by).toBe('panel');
    expect(planCanBeApproved(DESIGN, lost, false)).toBe(false);
    expect(planCanBeApproved(DESIGN, planShown(DESIGN, lost, seen(4)), false)).toBe(true);
    // What was known of a newer version is not forgotten with a read that failed.
    expect(newerThan(DESIGN, planShown(DESIGN, planShown(DESIGN, read, seen(4, 5)), null))).toBe(5);
  });

  it('gives no yes for another version that stands there, older or newer', () => {
    for (const version of [3, 5]) {
      const other = planShown(DESIGN, START, seen(version));
      expect(other.by).toBe('panel');
      expect(planCanBeApproved(DESIGN, other, false)).toBe(false);
    }
    expect(newerThan(DESIGN, planShown(DESIGN, START, seen(5)))).toBe(5);
  });
});

describe('the item of the newer version', () => {
  const find = async (keys: Record<number, string>) => {
    const world = askWorld();
    const rows = Object.keys(keys).map(n => row(Number(n), { raiser: 'board', raisedBy: 'daemon', from: undefined }));
    world.daemon.pages[''] = page([row(1), ...rows]);
    for (const [n, raiseKey] of Object.entries(keys))
      world.daemon.asks[`A${n}`] = full(Number(n), { raiser: 'board', raiseKey });
    return { found: await findNextPlan(world.client(), PLAN), asked: world.daemon.asked };
  };

  it('is the open one of the same task and a higher version, and only the Board’s items are looked into', async () => {
    const { found, asked } = await find({ 7: 'board.spec:F9:v9', 8: 'board.design:F12:v6', 9: 'board.spec:F12:v5' });
    expect(found).toMatchObject({ task: 'F12', version: 5, row: { id: 'A9' } });
    expect(asked.map(each => each.params?.ask).filter(each => each !== undefined)).toEqual(['A7', 'A8', 'A9']);
  });

  it('is nothing when only the same version waits', async () => {
    expect((await find({ 9: 'board.spec:F12:v4:after-A3' })).found).toBeUndefined();
  });
});

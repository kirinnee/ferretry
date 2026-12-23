/**
 * WHO IS LOOKING, AND WHAT MOVED: no page read in the last 90 s means no look and no event; a page read means its ferrets (and the
 * helpers under them) are looked at, and ONE event, with no ferret id, says something moved, at most every 2.5 s.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import { ANNOUNCE_GAP_MS, FiguresWatch, INTEREST_MS, WATCH_LIMIT } from '../../../daemon/lib/live/figures-watch.ts';

function rig(rows: readonly { id: string; state?: string; parent?: string }[]) {
  let now = 1_000_000;
  const stamps = new Map<string, string | undefined>();
  const looked: string[] = [];
  let told = 0;
  const watch = new FiguresWatch({
    nowMs: () => now,
    ferrets: async () =>
      rows.map(row =>
        ferretSummary({
          id: row.id,
          state: row.state ?? 'stopped',
          ...(row.parent === undefined ? {} : { parent: row.parent }),
        }),
      ),
    stamp: async (ferret: FerretId) => {
      looked.push(ferret);
      return stamps.get(ferret);
    },
    announce: () => {
      told += 1;
    },
  });
  return {
    watch,
    stamps,
    looked,
    told: () => told,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('usage#0 the figures watch', () => {
  test('nobody looking: nothing is looked at and nothing is said', async () => {
    const r = rig([{ id: 'a' }]);
    r.stamps.set('a', 's1');
    await r.watch.tick();
    r.stamps.set('a', 's2');
    await r.watch.tick();
    expect(r.looked).toEqual([]);
    expect(r.told()).toBe(0);
    expect(r.watch.watching).toBe(false);
  });

  test('the first look is not a move; a changed stamp is, and it is said once', async () => {
    const r = rig([{ id: 'a' }]);
    r.stamps.set('a', 's1');
    r.watch.touch('a');
    await r.watch.tick();
    expect(r.told()).toBe(0);
    await r.watch.tick();
    expect(r.told()).toBe(0);
    r.stamps.set('a', 's2');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    await r.watch.tick();
    expect(r.told()).toBe(1);
  });

  test('at most one event per 2.5 s for the whole machine, and what moved meanwhile is said when the gap has passed', async () => {
    const r = rig([{ id: 'a' }, { id: 'b' }]);
    r.stamps.set('a', 'a1');
    r.stamps.set('b', 'b1');
    r.watch.touch('a');
    r.watch.touch('b');
    await r.watch.tick();
    r.stamps.set('a', 'a2');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(1_000);
    r.stamps.set('b', 'b2');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
  });

  test('a working ferret that is not at rest is moving; a stopped one with no stamp is not', async () => {
    const r = rig([{ id: 'w', state: 'working' }, { id: 's' }]);
    r.watch.touch('s');
    await r.watch.tick();
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(0);
    r.watch.touch('w');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
  });

  test('a page reading a ferret watches its helpers too, and nobody else', async () => {
    const r = rig([
      { id: 'lead' },
      { id: 'helper', parent: 'lead' },
      { id: 'deeper', parent: 'helper' },
      { id: 'other' },
    ]);
    r.watch.touch('lead');
    await r.watch.tick();
    expect(new Set(r.looked)).toEqual(new Set(['lead', 'helper', 'deeper']));
  });

  test('touchAll watches the running ferrets only', async () => {
    const r = rig([{ id: 'run1', state: 'working' }, { id: 'done' }, { id: 'run2', state: 'working' }]);
    r.watch.touchAll();
    await r.watch.tick();
    expect(new Set(r.looked)).toEqual(new Set(['run1', 'run2']));
  });

  test('the interest ends after 90 s without a read, and a read keeps it', async () => {
    const r = rig([{ id: 'a' }]);
    r.stamps.set('a', 's1');
    r.watch.touch('a');
    r.advance(INTEREST_MS - 1_000);
    expect(r.watch.watching).toBe(true);
    r.watch.touch('a');
    r.advance(INTEREST_MS - 1_000);
    expect(r.watch.watching).toBe(true);
    r.advance(2_000);
    expect(r.watch.watching).toBe(false);
    await r.watch.tick();
    expect(r.looked).toEqual([]);
  });

  test('a machine with many running ferrets is looked at in its first WATCH_LIMIT only', async () => {
    const rows = Array.from({ length: WATCH_LIMIT + 30 }, (_, at) => ({ id: `f${String(at)}`, state: 'working' }));
    const r = rig(rows);
    r.watch.touchAll();
    await r.watch.tick();
    expect(r.looked).toHaveLength(WATCH_LIMIT);
  });

  test('the last line of a turn: a ferret at rest whose file then grows past its fold is a move, and a steady unread tail is said once', async () => {
    const r = rig([{ id: 'a' }]);
    r.watch.touch('a');
    r.stamps.set('a', 's1');
    await r.watch.tick();
    r.stamps.set('a', undefined);
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(1);
  });

  test('a ferret that leaves working inside one pass is a move, even when its state and its last line change together', async () => {
    const rows = [{ id: 'w', state: 'working' }];
    const r = rig(rows);
    r.watch.touch('w');
    r.stamps.set('w', undefined);
    await r.watch.tick();
    r.advance(ANNOUNCE_GAP_MS);
    // The turn ends: state idle and the file still ahead of the fold (no stamp), all inside one pass.
    rows[0] = { id: 'w', state: 'idle' };
    await r.watch.tick();
    expect(r.told()).toBe(2);
  });

  test('a ferret that stops being watched when it leaves working is said to have moved and is looked at once more after it settled', async () => {
    const rows = [{ id: 'w', state: 'working' }];
    const r = rig(rows);
    r.watch.touchAll();
    r.stamps.set('w', 's1');
    await r.watch.tick();
    expect(r.told()).toBe(0);
    rows[0] = { id: 'w', state: 'idle' };
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(1);
    // The next passes still look at it (it is not in the working list any more), then it is let go.
    r.looked.length = 0;
    r.advance(ANNOUNCE_GAP_MS);
    r.watch.touchAll();
    await r.watch.tick();
    expect(r.looked).toEqual(['w']);
    expect(r.told()).toBe(2);
    expect(SETTLE_PASSES).toBe(2);
    r.looked.length = 0;
    r.advance(ANNOUNCE_GAP_MS);
    r.watch.touchAll();
    await r.watch.tick();
    expect(r.looked).toEqual([]);
    expect(r.told()).toBe(2);
  });

  test('a state change alone is a move', async () => {
    const rows = [{ id: 'a', state: 'idle' }];
    const r = rig(rows);
    r.watch.touch('a');
    r.stamps.set('a', 's1');
    await r.watch.tick();
    r.advance(ANNOUNCE_GAP_MS);
    rows[0] = { id: 'a', state: 'blocked' };
    await r.watch.tick();
    expect(r.told()).toBe(1);
  });
});

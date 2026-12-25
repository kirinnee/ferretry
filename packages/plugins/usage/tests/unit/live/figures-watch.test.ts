/**
 * WHO IS LOOKING, AND WHAT MOVED: no page read in the last 90 s means no look and no event; a page read means its ferrets (and the
 * helpers under them) are looked at, and ONE event, with no ferret id, says something moved, at most every 2.5 s.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ferretSummary } from '@ferretry/core-ferrets/contract/testing';
import {
  ANNOUNCE_GAP_MS,
  FiguresWatch,
  INTEREST_MS,
  MAX_ROOTS,
  SETTLE_PASSES,
  WATCH_LIMIT,
} from '../../../daemon/lib/live/figures-watch.ts';

function rig(rows: readonly { id: string; state?: string; parent?: string }[]) {
  let now = 1_000_000;
  const marks = new Map<string, string | undefined>();
  const looked: string[] = [];
  const stale: string[] = [];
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
    mark: async (ferret: FerretId) => {
      looked.push(ferret);
      return marks.get(ferret);
    },
    announce: () => {
      told += 1;
    },
    moved: (ferret: FerretId) => {
      stale.push(ferret);
    },
  });
  return {
    watch,
    marks,
    looked,
    stale,
    told: () => told,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('usage#0 the figures watch', () => {
  test('a ferret whose file moved is named as moved (its held figure is stale), and one whose file stood still is not', async () => {
    const r = rig([{ id: 'a' }, { id: 'b' }]);
    r.marks.set('a', 's1');
    r.marks.set('b', 't1');
    r.watch.touch('a');
    r.watch.touch('b');
    await r.watch.tick();
    // the first look at each is a move
    expect([...r.stale].sort()).toEqual(['a', 'b']);
    r.stale.length = 0;
    r.marks.set('a', 's2');
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.stale).toEqual(['a']);
  });

  test('nobody looking: nothing is looked at and nothing is said', async () => {
    const r = rig([{ id: 'a' }]);
    r.marks.set('a', 's1');
    await r.watch.tick();
    r.marks.set('a', 's2');
    await r.watch.tick();
    expect(r.looked).toEqual([]);
    expect(r.told()).toBe(0);
    expect(r.watch.watching).toBe(false);
  });

  test('the FIRST look is a move (a line may have landed since the page read), a changed mark is another, each said once', async () => {
    const r = rig([{ id: 'a' }]);
    r.marks.set('a', 's1');
    r.watch.touch('a');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.marks.set('a', 's2');
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
  });

  test('a page that comes back after 90 s is told once more at its first look', async () => {
    const r = rig([{ id: 'a' }]);
    r.marks.set('a', 's1');
    r.watch.touch('a');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(INTEREST_MS + 1_000);
    await r.watch.tick();
    r.marks.set('a', 's2');
    r.watch.touch('a');
    await r.watch.tick();
    expect(r.told()).toBe(2);
  });

  test('at most one event per 2.5 s for the whole machine, and what moved meanwhile is said when the gap has passed', async () => {
    const r = rig([{ id: 'a' }, { id: 'b' }]);
    r.marks.set('a', 'a1');
    r.marks.set('b', 'b1');
    r.watch.touch('a');
    r.watch.touch('b');
    await r.watch.tick();
    r.marks.set('a', 'a2');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(1_000);
    r.marks.set('b', 'b2');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
  });

  test('a ferret without a readable transcript gives ONE event, then silence, whether it works or not', async () => {
    const r = rig([{ id: 'w', state: 'working' }, { id: 's' }]);
    r.watch.touch('w');
    r.watch.touch('s');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    for (let pass = 0; pass < 5; pass += 1) {
      r.advance(ANNOUNCE_GAP_MS);
      await r.watch.tick();
    }
    expect(r.told()).toBe(1);
  });

  test('a ferret that becomes unreadable is one move; one that becomes readable again is another', async () => {
    const r = rig([{ id: 'a' }]);
    r.watch.touch('a');
    r.marks.set('a', 'm1');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.marks.set('a', undefined);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
    r.marks.set('a', 'm2');
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(3);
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
    r.marks.set('a', 's1');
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

  test('the last line of a turn: a file that grows is a move, one that does not grow is none, a working ferret included', async () => {
    const rows = [{ id: 'w', state: 'working' }];
    const r = rig(rows);
    r.watch.touch('w');
    r.marks.set('w', 'size-100');
    await r.watch.tick();
    // Working, and the file does not grow: not moving, however long it goes on.
    for (let pass = 0; pass < 4; pass += 1) {
      r.advance(ANNOUNCE_GAP_MS);
      await r.watch.tick();
    }
    expect(r.told()).toBe(1);
    // The turn ends: its state and its last line come inside one pass.
    rows[0] = { id: 'w', state: 'idle' };
    r.marks.set('w', 'size-180');
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
    // The state alone changes after the last line: that is a move too.
    rows[0] = { id: 'w', state: 'idle' };
    r.marks.set('w', 'size-181');
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(3);
  });

  test('a ferret that stops being watched when it leaves working is said to have moved and is looked at once more after it settled', async () => {
    const rows = [{ id: 'w', state: 'working' }];
    const r = rig(rows);
    r.watch.touchAll();
    r.marks.set('w', 's1');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    rows[0] = { id: 'w', state: 'idle' };
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
    // The next passes still look at it (it is not in the working list any more), then it is let go.
    r.looked.length = 0;
    r.advance(ANNOUNCE_GAP_MS);
    r.watch.touchAll();
    await r.watch.tick();
    expect(r.looked).toEqual(['w']);
    expect(r.told()).toBe(3);
    expect(SETTLE_PASSES).toBe(2);
    r.looked.length = 0;
    r.advance(ANNOUNCE_GAP_MS);
    r.watch.touchAll();
    await r.watch.tick();
    expect(r.looked).toEqual([]);
    expect(r.told()).toBe(3);
  });

  test('a state change alone is a move', async () => {
    const rows = [{ id: 'a', state: 'idle' }];
    const r = rig(rows);
    r.watch.touch('a');
    r.marks.set('a', 's1');
    await r.watch.tick();
    r.advance(ANNOUNCE_GAP_MS);
    rows[0] = { id: 'a', state: 'stopped' };
    await r.watch.tick();
    expect(r.told()).toBe(2);
  });

  test('a machine clock set back an hour does not silence the watch', async () => {
    const r = rig([{ id: 'a' }]);
    r.watch.touch('a');
    r.marks.set('a', 's1');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(-3_600_000);
    r.marks.set('a', 's2');
    await r.watch.tick();
    r.advance(ANNOUNCE_GAP_MS);
    await r.watch.tick();
    expect(r.told()).toBe(2);
    // The interest still lapses 90 s after the last read, by the steady count, not by the wall.
    r.advance(INTEREST_MS + 1_000);
    expect(r.watch.watching).toBe(false);
  });

  test('the ferret of an open page is looked at before the merely running ones, whatever the cap', async () => {
    const rows = [
      ...Array.from({ length: WATCH_LIMIT + 20 }, (_, at) => ({ id: `run${String(at)}`, state: 'working' })),
      { id: 'page', state: 'stopped' },
    ];
    const r = rig(rows);
    r.watch.touchAll();
    r.watch.touch('page');
    await r.watch.tick();
    expect(r.looked).toContain('page');
    expect(r.looked).toHaveLength(WATCH_LIMIT);
  });

  test('a page list is capped: the interest read longest ago goes first, and a ferret already listed keeps its place', async () => {
    const r = rig([{ id: 'x' }]);
    for (let at = 0; at < MAX_ROOTS; at += 1) {
      r.watch.touch(`f${String(at)}`);
      r.advance(10);
    }
    expect(r.watch.roots).toHaveLength(MAX_ROOTS);
    r.watch.touch('f5'); // read again: still one entry, in its old place
    expect(r.watch.roots).toHaveLength(MAX_ROOTS);
    r.watch.touch('fresh');
    expect(r.watch.roots).toHaveLength(MAX_ROOTS);
    expect(r.watch.roots).toContain('fresh');
    expect(r.watch.roots).toContain('f5');
    expect(r.watch.roots).not.toContain('f0');
  });

  test('something that moved without a ferret file (a session newly counted) is said while a page looks, and never when none does', async () => {
    const nobody = rig([{ id: 'a' }]);
    nobody.watch.noteMoved();
    await nobody.watch.tick();
    expect(nobody.told()).toBe(0);
    const r = rig([{ id: 'a' }]);
    r.marks.set('a', 's1');
    r.watch.touch('a');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    r.advance(ANNOUNCE_GAP_MS);
    r.watch.noteMoved();
    await r.watch.tick();
    expect(r.told()).toBe(2);
  });

  test('a look that throws is a ferret that cannot be read: one event, then silence', async () => {
    let told = 0;
    let now = 1_000_000;
    const watch = new FiguresWatch({
      nowMs: () => now,
      ferrets: async () => [ferretSummary({ id: 'a', state: 'stopped' })],
      mark: async () => {
        throw new Error('gone');
      },
      announce: () => {
        told += 1;
      },
    });
    watch.touch('a');
    await watch.tick();
    now += ANNOUNCE_GAP_MS;
    await watch.tick();
    expect(told).toBe(1);
  });

  test('two open pages on two big packs (over 80 ferrets together) give no event when nothing moves, whatever order they are read in', async () => {
    const pack = (lead: string) => [
      { id: lead },
      ...Array.from({ length: 49 }, (_, at) => ({ id: `${lead}-${String(at)}`, parent: lead })),
    ];
    const r = rig([...pack('a'), ...pack('b')]);
    for (const id of ['a', 'b']) r.marks.set(id, 'm');
    for (const row of [...pack('a'), ...pack('b')]) r.marks.set(row.id, 'm');
    r.watch.touch('a');
    r.watch.touch('b');
    await r.watch.tick();
    expect(r.told()).toBe(1);
    // Each page reads again, in the other order every time: the list must not shuffle and no ferret is a "first look" again.
    for (let pass = 0; pass < 12; pass += 1) {
      r.advance(ANNOUNCE_GAP_MS);
      r.watch.touch(pass % 2 === 0 ? 'b' : 'a');
      r.watch.touch(pass % 2 === 0 ? 'a' : 'b');
      await r.watch.tick();
    }
    expect(r.told()).toBe(1);
  });
});

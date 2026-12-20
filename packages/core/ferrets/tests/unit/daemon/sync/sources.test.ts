import { describe, expect, test } from 'bun:test';
import type { ApiRequest, SyncRecord } from '@ferretry/kernel/contract';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretSyncSources } from '../../../../daemon/lib/sync/sources.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import type { FerretRecord, FerretSummary } from '../../../../contract/index.ts';

/** The value, or a failed test that says it was missing. */
const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('expected a value');
  return value;
};

const request = { principal: { kind: 'device' } } as unknown as ApiRequest;
const notADevice = {} as ApiRequest;
const record = (id: string, over: Partial<FerretRecord> = {}): FerretRecord => ({
  format: 1,
  id: ferretId(id),
  name: id,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work',
  state: 'idle',
  createdAt: T0,
  stateAt: T0,
  ...over,
});

/** The sources over a real registry: every registry change is told the way the daemon tells it, and the timer is the test's. */
function rig(options: { archived?: Set<string> } = {}) {
  const timers: (() => void)[] = [];
  const dues: number[] = [];
  const delays: (number | undefined)[] = [];
  const clock = { now: 1_000_000 };
  const archived = options.archived ?? new Set<string>();
  const holder: { sources?: FerretSyncSources } = {};
  const reads = { live: 0 };
  const registry = new FerretRegistry([], change => holder.sources?.changed(change.ferret));
  const live = (summary: FerretSummary): boolean => !(archived.has(summary.id) && summary.state === 'stopped');
  const sources = new FerretSyncSources({
    live: () => {
      reads.live += 1;
      return registry.list().filter(live);
    },
    summary: ferret => {
      const found = registry.summary(ferretId(ferret));
      return found !== undefined && live(found) ? found : undefined;
    },
    epoch: 5,
    defer: (run, ms) => {
      timers.push(run);
      dues.push(clock.now + (ms ?? 25));
      delays.push(ms);
    },
    now: () => clock.now,
  });
  holder.sources = sources;
  return {
    registry,
    sources,
    reads,
    archived,
    timers,
    delays,
    clock,
    // Every tick is a moment later than the fleet object's batch time unless a test says how long it was.
    tick: (after = 300) => {
      clock.now += after;
      for (let at = timers.length - 1; at >= 0; at -= 1) {
        const run = timers[at];
        if (run === undefined || (dues[at] ?? 0) > clock.now) continue;
        timers.splice(at, 1);
        dues.splice(at, 1);
        run();
      }
    },
  };
}

const heard = (source: { follow(id: string, l: (r: SyncRecord) => void): () => void }, id: string): SyncRecord[] => {
  const records: SyncRecord[] = [];
  source.follow(id, record => records.push(record));
  return records;
};

describe('the two sources', () => {
  test('each serves its own kind and nothing else', () => {
    const { sources, registry } = rig();
    registry.put(record('a'));
    expect(sources.fleet.kind).toBe('fleet');
    expect(sources.ferret.kind).toBe('ferret');
    expect(sources.fleet.head('fleet:rows')).toBeDefined();
    expect(sources.fleet.head('fleet:other')).toBeUndefined();
    expect(sources.ferret.head('ferret:a')).toBeDefined();
    expect(sources.ferret.head('ferret:missing')).toBeUndefined();
    expect(sources.ferret.head('thing:a')).toBeUndefined();
  });

  test('the guard says no to a caller that is not a paired device, and to an object that is not there', () => {
    const open = rig();
    open.registry.put(record('a'));
    expect(open.sources.fleet.allows('fleet:rows', request)).toBe(true);
    expect(open.sources.fleet.allows('fleet:other', request)).toBe(false);
    expect(open.sources.ferret.allows('ferret:a', request)).toBe(true);
    expect(open.sources.ferret.allows('ferret:nobody', request)).toBe(false);
    expect(open.sources.ferret.allows('other:a', request)).toBe(false);

    expect(open.sources.fleet.allows('fleet:rows', notADevice)).toBe(false);
    expect(open.sources.ferret.allows('ferret:a', notADevice)).toBe(false);
  });

  test('an archived stopped ferret is not in the fleet and has no status, as the live list leaves it out', () => {
    const { sources, registry, archived } = rig();
    registry.put(record('a', { state: 'stopped' }));
    registry.put(record('b'));
    archived.add('a');
    const page = sources.fleet.snapshot('fleet:rows', 100_000);
    expect(Object.keys(page?.page as object)).toEqual(['b']);
    expect(sources.ferret.allows('ferret:a', request)).toBe(false);
    expect(sources.ferret.head('ferret:a')).toBeUndefined();
  });
});

describe('changes', () => {
  test('a burst of registry changes is told once per tick, as one patch per object', () => {
    const { sources, registry, tick, timers } = rig();
    registry.put(record('a'));
    const fleet = heard(sources.fleet, 'fleet:rows');
    const status = heard(sources.ferret, 'ferret:a');
    registry.put(record('a', { state: 'working' }));
    registry.put(record('a', { state: 'idle' }));
    registry.put(record('a', { state: 'working' }));
    expect(timers).toHaveLength(1);
    expect(fleet).toEqual([]);
    tick();
    expect(fleet).toHaveLength(1);
    expect(fleet[0]?.change).toEqual({ op: 'patch', patch: [{ op: 'add', path: '/a/state', value: 'working' }] });
    expect(status).toHaveLength(1);
    expect(status[0]?.change).toEqual({ op: 'patch', patch: [{ op: 'add', path: '/state', value: 'working' }] });
    // A tick with nothing moved says nothing; the next change asks for a new tick.
    registry.put(record('a', { state: 'working' }));
    tick();
    expect(fleet).toHaveLength(1);
  });

  test('a new ferret is one added row; a removed one is a removed row and the end of its own object', () => {
    const { sources, registry, tick } = rig();
    registry.put(record('a'));
    const fleet = heard(sources.fleet, 'fleet:rows');
    const own = heard(sources.ferret, 'ferret:b');
    expect(own).toEqual([]);
    registry.put(record('b'));
    tick();
    expect(fleet[0]?.change).toMatchObject({ op: 'patch', patch: [{ op: 'add', path: '/b' }] });

    const status = heard(sources.ferret, 'ferret:b');
    registry.remove(ferretId('b'));
    tick();
    expect(fleet[1]?.change).toEqual({ op: 'patch', patch: [{ op: 'remove', path: '/b' }] });
    expect(status[0]?.change).toEqual({ op: 'patch', patch: [{ op: 'remove', path: '' }] });
    expect(sources.ferret.allows('ferret:b', request)).toBe(false);
  });

  test('a resume from a version catches up with the records after it', () => {
    const { sources, registry, tick } = rig();
    registry.put(record('a'));
    const from = must(sources.fleet.head('fleet:rows'));
    sources.fleet.follow('fleet:rows', () => {});
    registry.put(record('a', { state: 'working' }));
    tick();
    registry.put(record('b'));
    tick();
    expect(sources.fleet.since('fleet:rows', from, 10)).toHaveLength(2);
    expect(sources.fleet.head('fleet:rows')?.seq).toBe(from.seq + 2);
  });

  test('with nobody following, a change rebuilds nothing; the next device to ask finds it read once, fresh', () => {
    const { sources, registry, tick, reads } = rig();
    registry.put(record('a'));
    const from = must(sources.fleet.head('fleet:rows'));
    const cancel = sources.fleet.follow('fleet:rows', () => {});
    cancel();
    cancel();
    const before = reads.live;
    registry.put(record('a', { state: 'working' }));
    tick();
    registry.put(record('b'));
    tick();
    expect(reads.live).toBe(before);
    // The first to ask reads it once, and a resume from before gets the one record that carries both changes.
    expect(sources.fleet.since('fleet:rows', from, 10)).toHaveLength(1);
    expect(reads.live).toBe(before + 1);
    expect(Object.keys(must(sources.fleet.snapshot('fleet:rows', 100_000)).page as object)).toEqual(['b', 'a']);
    expect(reads.live).toBe(before + 1);
    // A ferret'\''s status is the same: stale until asked.
    const status = must(sources.ferret.head('ferret:a'));
    registry.put(record('a', { state: 'idle' }));
    tick();
    expect(sources.ferret.since('ferret:a', status, 10)).toHaveLength(1);
  });

  test('an object nobody follows costs no read at a tick', () => {
    const { registry, tick, timers } = rig();
    registry.put(record('a'));
    registry.put(record('a', { state: 'working' }));
    expect(timers).toHaveLength(1);
    tick();
    expect(timers).toHaveLength(0);
  });
});

describe('a window that fills up while a device follows it', () => {
  const many = (from: number, count: number) =>
    Array.from({ length: count }, (_, at) =>
      record(`ferret-${String(from + at).padStart(3, '0')}`, { state: 'working' }),
    );

  test('the device is told with a reset the moment rows are left out, and again when they all fit', () => {
    const { sources, registry, tick } = rig();
    for (const one of many(0, 60)) registry.put(one);
    const first = must(sources.fleet.snapshot('fleet:rows', 100_000));
    expect(first.more).toBe(false);
    const fleet = heard(sources.fleet, 'fleet:rows');
    for (const one of many(60, 600)) registry.put(one);
    tick();
    // One record at a version the follower did not expect: the feed answers it with a snapshot, whose flag is the truth.
    expect(fleet).toHaveLength(2);
    const last = must(fleet[fleet.length - 1]);
    expect(last.version.seq).toBe(first.version.seq + 3);
    expect(must(sources.fleet.snapshot('fleet:rows', 100_000)).more).toBe(true);
    // A device resuming from before it is handed records with a version missing between them: the feed answers that with a reset.
    expect(sources.fleet.since('fleet:rows', first.version, 50)?.map(one => one.version.seq)).toEqual([
      first.version.seq + 1,
      first.version.seq + 3,
    ]);
    // Ferrets leave: the window holds all again, and that is told the same way.
    for (const one of many(60, 600)) registry.put({ ...one, state: 'stopped' });
    for (let at = 0; at < 600; at += 1) registry.remove(ferretId(`ferret-${String(60 + at).padStart(3, '0')}`));
    tick();
    expect(must(sources.fleet.snapshot('fleet:rows', 100_000)).more).toBe(false);
  });

  test('a row cut off with the document otherwise unchanged is still told', () => {
    const { sources, registry, tick } = rig();
    for (const one of many(0, 70)) registry.put(one);
    sources.fleet.snapshot('fleet:rows', 100_000);
    const fleet = heard(sources.fleet, 'fleet:rows');
    let kept = 0;
    // Stopped ferrets rank last, so each one either fits or is cut; the first cut leaves the document as it was.
    for (let at = 0; at < 200 && !must(sources.fleet.snapshot('fleet:rows', 100_000)).more; at += 1) {
      kept = Object.keys(must(sources.fleet.snapshot('fleet:rows', 100_000)).page as object).length;
      registry.put(record(`stopped-${String(at).padStart(3, '0')}`, { state: 'stopped' }));
      tick();
    }
    const after = must(sources.fleet.snapshot('fleet:rows', 100_000));
    expect(after.more).toBe(true);
    expect(Object.keys(after.page as object)).toHaveLength(kept);
    const told = must(fleet[fleet.length - 1]);
    expect(told.version.seq).toBe(after.version.seq);
    expect(told.version.seq).toBeGreaterThan(fleet.length + 1);
  });

  test('at the edge the flag does not flap: twenty times in and out is at most two resets', () => {
    const { sources, registry, tick } = rig();
    for (const one of many(0, 70)) registry.put(one);
    sources.fleet.snapshot('fleet:rows', 100_000);
    const fleet = heard(sources.fleet, 'fleet:rows');
    let edge = 0;
    for (; edge < 200 && !must(sources.fleet.snapshot('fleet:rows', 100_000)).more; edge += 1) {
      registry.put(record(`stopped-${String(edge).padStart(3, '0')}`, { state: 'stopped' }));
      tick();
    }
    const last = ferretId(`stopped-${String(edge - 1).padStart(3, '0')}`);
    for (let again = 0; again < 20; again += 1) {
      registry.remove(last);
      tick();
      registry.put(record(last, { state: 'stopped' }));
      tick();
    }
    const seqs = fleet.map(one => one.version.seq);
    const resets = seqs.filter((seq, at) => at > 0 && seq - (seqs[at - 1] ?? 0) > 1).length;
    expect(must(sources.fleet.snapshot('fleet:rows', 100_000)).more).toBe(true);
    expect(resets).toBeLessThanOrEqual(2);
  });

  describe("the fleet object's rate", () => {
    test("the first change is told at the usual moment, the ones after it within a quarter second go together at its end; one ferret's own object stays quick", () => {
      const { registry, sources, tick, timers, delays } = rig();
      registry.put(record('a'));
      registry.put(record('b'));
      const fleet = heard(sources.fleet, 'fleet:rows');
      const ownA = heard(sources.ferret, 'ferret:a');
      registry.put(record('a', { state: 'working' }));
      expect(delays).toEqual([25]);
      tick(300);
      expect(fleet).toHaveLength(1);
      expect(ownA).toHaveLength(1);
      // A second change 100 ms later: its own object is told at once, the fleet waits for the rest of the quarter second.
      delays.length = 0;
      registry.put(record('b', { state: 'working' }));
      registry.put(record('a', { state: 'idle' }));
      tick(100);
      expect(fleet).toHaveLength(1);
      expect(ownA).toHaveLength(2);
      expect(delays).toEqual([25, 150]);
      expect(timers).toHaveLength(1);
      tick(150);
      expect(fleet).toHaveLength(2);
      expect(timers).toHaveLength(0);
    });

    test('a clock that jumps back never holds the fleet for longer than a batch: the change is told at once', () => {
      const { registry, sources, tick, clock, timers } = rig();
      registry.put(record('a'));
      sources.fleet.head('fleet:rows');
      tick(300);
      const fleet = heard(sources.fleet, 'fleet:rows');
      registry.put(record('a', { state: 'working' }));
      tick(300);
      expect(fleet).toHaveLength(1);
      // An hour back: the last batch is an hour in the future now.
      clock.now -= 3_600_000;
      registry.put(record('a', { state: 'idle' }));
      tick(25);
      expect(fleet).toHaveLength(2);
      expect(timers).toHaveLength(0);
    });

    test('a busy fleet is at most four batches a second, and nothing is lost: the last change is always told', () => {
      const { registry, sources, tick } = rig();
      for (let at = 0; at < 60; at += 1) registry.put(record('f' + String(at).padStart(3, '0')));
      sources.fleet.head('fleet:rows');
      tick(300);
      const fleet = heard(sources.fleet, 'fleet:rows');
      let batches = 0;
      let told = fleet.length;
      // One change every 25 ms for a second: forty ticks.
      for (let step = 0; step < 40; step += 1) {
        registry.put(
          record('f' + String(step).padStart(3, '0'), {
            state: 'working',
            stateAt: new Date(Date.parse(T0) + step * 1000).toISOString() as FerretRecord['stateAt'],
          }),
        );
        tick(25);
        if (fleet.length > told) {
          batches += 1;
          told = fleet.length;
        }
      }
      expect(batches).toBeLessThanOrEqual(5);
      expect(batches).toBeGreaterThanOrEqual(3);
      tick(300);
      const last = must(sources.fleet.snapshot('fleet:rows', 1_000_000)).page as Record<string, { state: string }>;
      expect(last.f039?.state).toBe('working');
    });
  });
});

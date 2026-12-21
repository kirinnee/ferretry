import { describe, expect, test } from 'bun:test';
import type { SyncChange, SyncRecord } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import { ferretId, ferretSummary } from '../../../../contract/testing/index.ts';
import type { FerretState, FerretSummary } from '../../../../contract/index.ts';
import { fleetWindow } from '../../../../daemon/lib/sync/projection.ts';
import { FerretSyncSources } from '../../../../daemon/lib/sync/sources.ts';

/** The page the kernel asks a snapshot to fit (its reset page). */
const RESET_PAGE_BYTES = 32_234;

type Row = Record<string, JsonValue>;
type Document = Record<string, Row>;

/**
 * The device's side of a patch, as strict as the app's: a path through, or a removal of, a key it does not hold is refused.
 * The fleet's patches only ever speak of rows (`/<id>`) and their members (`/<id>/<field>`).
 */
function apply(held: Document, change: SyncChange): void {
  if (change.op !== 'patch') throw new Error(`not a patch: ${change.op}`);
  for (const operation of change.patch as readonly { op: string; path: string; value?: JsonValue }[]) {
    const tokens = operation.path.slice(1).split('/');
    const last = tokens.pop() as string;
    let node: Record<string, JsonValue> = held;
    for (const token of tokens) {
      if (!Object.hasOwn(node, token)) throw new Error(`a patch through a key that is not there: ${operation.path}`);
      node = node[token] as Record<string, JsonValue>;
    }
    if (operation.op === 'add') node[last] = operation.value as JsonValue;
    else if (Object.hasOwn(node, last)) delete node[last];
    else throw new Error(`a patch to a key that is not there: ${operation.path}`);
  }
}

/** A repeatable stream of numbers below `limit`. */
function random(seed: number): (limit: number) => number {
  let state = seed;
  return limit => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
}

describe('the fleet object as a window', () => {
  test('a device that took one reset follows 300 ferrets through changes, starts, stops and removals', () => {
    const roll = random(7);
    const states: readonly FerretState[] = ['starting', 'working', 'idle', 'stopped', 'stopped', 'stopped'];
    const ferrets = new Map<string, FerretSummary>();
    let born = 0;
    const make = (id: string): FerretSummary =>
      ferretSummary({
        id,
        state: states[roll(states.length)] as FerretState,
        ...(roll(2) === 0 ? { title: 't'.repeat(1 + roll(120)) } : {}),
      });
    const start = (): string => {
      const id = `f${born++}`;
      ferrets.set(id, make(id));
      return id;
    };
    for (let n = 0; n < 300; n += 1) start();

    const timers: (() => void)[] = [];
    const sources = new FerretSyncSources({
      live: () => [...ferrets.values()],
      summary: ferret => ferrets.get(ferretId(ferret)),
      epoch: 1,
      defer: run => void timers.push(run),
      now: (() => {
        let at = 0;
        return () => (at += 300);
      })(),
    });
    const first = sources.fleet.snapshot('fleet:rows', RESET_PAGE_BYTES);
    expect(first?.more).toBe(true);
    const device = structuredClone(first?.page) as Document;
    const records: SyncRecord[] = [];
    sources.fleet.follow('fleet:rows', record => records.push(record));

    for (let step = 0; step < 600; step += 1) {
      for (let n = 0; n <= roll(3); n += 1) {
        const ids = [...ferrets.keys()];
        const id = ids[roll(ids.length)] as string;
        const what = roll(4);
        if (what === 0) sources.changed(start());
        else if (what === 1) ferrets.delete(id);
        else ferrets.set(id, make(id));
        sources.changed(id);
      }
      for (const run of timers.splice(0)) run();
      for (const record of records.splice(0)) apply(device, record.change);
      const window = fleetWindow([...ferrets.values()]);
      expect(device).toEqual(window.document as Document);
      expect(sources.fleet.snapshot('fleet:rows', RESET_PAGE_BYTES)?.more).toBe(window.more);
    }
  });

  test('a ferret outside the window changes nothing a device holds', () => {
    const ferrets = Array.from({ length: 300 }, (_, n) =>
      ferretSummary({ id: `f${n}`, state: 'stopped', title: 'x'.repeat(120) }),
    );
    const timers: (() => void)[] = [];
    const sources = new FerretSyncSources({
      live: () => ferrets,
      summary: ferret => ferrets.find(each => each.id === ferret),
      epoch: 1,
      defer: run => void timers.push(run),
      now: (() => {
        let at = 0;
        return () => (at += 300);
      })(),
    });
    const before = sources.fleet.head('fleet:rows');
    ferrets[0] = ferretSummary({ id: 'f0', state: 'stopped', title: 'renamed' });
    sources.changed('f0');
    for (const run of timers.splice(0)) run();
    expect(sources.fleet.head('fleet:rows')).toEqual(before as NonNullable<typeof before>);
  });
});

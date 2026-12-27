/**
 * WHAT THE AGENDA FORGETS ON AN ARCHIVE (R1, PLAN §13c): `seen.json`, `modes.json`, `nudges.json` and `rest-nudges.json` keep no
 * row about an archived ask or an archived ferret, so they stay bounded however many ferrets and asks come and go.
 */
import { describe, expect, test } from 'bun:test';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { state } from '@ferretry/kernel/host';
import { DAEMON_AGENDA_ID, MODES, NOTICES, NUDGES, REST_NUDGES, SEEN } from '../../../contract/index.ts';
import { StateForgetter } from '../../../daemon/adapters/state-forget.ts';

const AT = InstantSchema.parse('2026-12-01T00:00:00.000Z');
const FILES = [SEEN, MODES, NUDGES, REST_NUDGES] as const;
/**
 * How many ferrets or asks come and go in each bounded-growth proof. A leak of even one row is tens of bytes a round against a
 * 200-byte limit, so 2,000 shows it as surely as 30,000 does; `FY_TEST_FULL=1` (nightly) runs the full 30,000.
 */
const ROUNDS = process.env.FY_TEST_FULL === '1' ? 30_000 : 2_000;
const REST = { since: AT, nudges: 1, at: AT, sendId: 's' };

const world = () => {
  const port = state.createStatePort({
    home: '/tmp/agenda-forget',
    pluginId: 'agenda',
    fs: state.createMemoryHostFs(),
    files: [...FILES, NOTICES],
  });
  const seeds = async (ferret: string, asks: readonly string[]): Promise<void> => {
    await port.update(SEEN, c => ({
      format: 1 as const,
      seen: { ...c?.seen, [ferret]: Object.fromEntries(asks.map(a => [a, AT])) },
    }));
    await port.update(MODES, c => ({
      format: 1 as const,
      modes: { ...c?.modes, [ferret]: { enabled: true, at: AT } },
    }));
    await port.update(NUDGES, c => ({
      format: 1 as const,
      nudged: { ...c?.nudged, [ferret]: { sendId: 'x', at: AT } },
    }));
    await port.update(REST_NUDGES, c => ({
      format: 1 as const,
      ferrets: { ...c?.ferrets, [ferret]: Object.fromEntries(asks.map(a => [a, REST])) },
    }));
  };
  const sizes = async () =>
    Object.fromEntries(
      await Promise.all(FILES.map(async def => [def.name, JSON.stringify(await held(def as never)).length] as const)),
    );
  /** The document a file holds now (an absent file is `undefined`). */
  const held = async <S>(def: StateFileDef<string, S>): Promise<S | undefined> => {
    const read = await port.read(def);
    if (!read.ok) throw new Error(read.error.sentence);
    return read.value;
  };
  return { port, seeds, sizes, held, forget: new StateForgetter(port) };
};

describe('an archived ask', () => {
  test('loses its notice mark whichever board it is on; since when a notice counts stays', async () => {
    const { port, held, forget } = world();
    const mark = { version: 1, at: AT };
    await port.update(NOTICES, () => ({ format: 1 as const, since: AT, seen: { A1: mark, A2: mark } }));
    await forget.ask(DAEMON_AGENDA_ID, 'A1');
    await forget.ask('f1', 'A9');
    expect(await held(NOTICES)).toEqual({ format: 1, since: AT, seen: { A2: mark } });
  });

  test('loses its seen mark and rest-nudge counters, and nothing else; its ferret row goes with its last ask', async () => {
    const { seeds, held, forget } = world();
    await seeds('f1', ['A1', 'A2']);
    await seeds('f2', ['A1']);
    await forget.ask('f1', 'A1');
    expect(Object.keys((await held(SEEN))?.seen.f1 ?? {})).toEqual(['A2']);
    expect(Object.keys((await held(SEEN))?.seen.f2 ?? {})).toEqual(['A1']);
    expect(Object.keys((await held(REST_NUDGES))?.ferrets.f1 ?? {})).toEqual(['A2']);
    await forget.ask('f1', 'A2');
    expect(Object.keys((await held(SEEN))?.seen ?? {})).toEqual(['f2']);
    expect(Object.keys((await held(REST_NUDGES))?.ferrets ?? {})).toEqual(['f2']);
    // The ferret's mode and nudge are the ferret's, not the ask's.
    expect(Object.keys((await held(MODES))?.modes ?? {}).sort()).toEqual(['f1', 'f2']);
    expect(Object.keys((await held(NUDGES))?.nudged ?? {}).sort()).toEqual(['f1', 'f2']);
  });

  test('an ask the agenda never recorded writes nothing', async () => {
    const { port, seeds, forget } = world();
    await seeds('f1', ['A1']);
    const before = await port.version(SEEN);
    await forget.ask('f1', 'A99');
    await forget.ask('nobody', 'A1');
    expect(await port.version(SEEN)).toEqual(before);
  });
});

describe('an archived ferret', () => {
  test('loses its row in all four files and no other ferret does; a second call finds nothing', async () => {
    const { seeds, held, forget } = world();
    await seeds('f1', ['A1']);
    await seeds('f2', ['A2']);
    await forget.ferret('f1');
    await forget.ferret('f1');
    expect(Object.keys((await held(SEEN))?.seen ?? {})).toEqual(['f2']);
    expect(Object.keys((await held(MODES))?.modes ?? {})).toEqual(['f2']);
    expect(Object.keys((await held(NUDGES))?.nudged ?? {})).toEqual(['f2']);
    expect(Object.keys((await held(REST_NUDGES))?.ferrets ?? {})).toEqual(['f2']);
  });

  test('many ferrets come, are recorded and are archived: every file stays a few rows, never growing', async () => {
    const { seeds, sizes, forget } = world();
    let largest = 0;
    for (let n = 0; n < ROUNDS; n += 1) {
      const ferret = `f${n}`;
      await seeds(ferret, [`A${n}`]);
      await forget.ferret(ferret);
      if (n % Math.floor(ROUNDS / 6) === 0) largest = Math.max(largest, ...Object.values(await sizes()));
    }
    const final = await sizes();
    // Each file is `{"ok":true,"value":{"format":1,"<key>":{}}}`: tens of bytes, not the 4 MiB 30,000 rows would take.
    for (const size of Object.values(final)) expect(size).toBeLessThan(200);
    expect(largest).toBeLessThan(2_000);
  }, 120_000);

  test('many asks are seen and archived one by one: the seen file stays empty', async () => {
    const { seeds, sizes, forget } = world();
    await seeds('f1', []);
    for (let n = 0; n < ROUNDS; n += 1) {
      await seeds('f1', [`A${n}`]);
      await forget.ask('f1', `A${n}`);
    }
    expect((await sizes()).seen).toBeLessThan(200);
  }, 120_000);

  test('many MACHINE asks (no ferret: the machine board) are seen and archived one by one: the seen file stays empty', async () => {
    const { seeds, sizes, held, forget } = world();
    await seeds(DAEMON_AGENDA_ID, []);
    for (let n = 0; n < ROUNDS; n += 1) {
      await seeds(DAEMON_AGENDA_ID, [`A${n}`]);
      await forget.ask(DAEMON_AGENDA_ID, `A${n}`);
    }
    expect((await sizes()).seen).toBeLessThan(200);
    expect(Object.keys((await held(SEEN))?.seen ?? {})).toEqual([]);
  }, 120_000);
});

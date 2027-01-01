import { describe, expect, test } from 'bun:test';
import { type Instant, instantFromEpochMs, ok } from '@ferretry/std';
import {
  type FerretChangedPayload,
  FerretChangedPayloadSchema,
  type FerretId,
  type HarnessTailRecord,
} from '../../../../contract/index.ts';
import { emptyChildEnvironment, FakeHarness, fenced, ferretId } from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { TURN_WATCH_INTERVAL_MS } from '../../../../daemon/lib/session/peers/turn.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';
import { FLEET_NOW, fleetOf } from '../../../support/daemon/turn-watch-fleet.ts';

/**
 * A person writes in the ferret's own terminal and it answers within the 10 s a quiet ferret waits for its next look. The REAL turn watch
 * finds the turn in the transcript, and the real Ferrets service announces it as the two changes every other part acts on: began, ended.
 */
const START = Date.parse(FLEET_NOW);
const at = (second: number): Instant => instantFromEpochMs(START + second * 1_000);
const turn = (second: number): HarnessTailRecord[] => [
  { kind: 'message', role: 'user', at: at(second) },
  { kind: 'message', role: 'assistant', at: at(second + 1) },
  { kind: 'turn', state: 'completed', at: at(second + 1) },
];

async function world(registryState: 'working' | 'idle' | 'stopped' = 'idle') {
  const announced: FerretChangedPayload[] = [];
  let saves = 0;
  let ticks = 0;
  let records: readonly HarnessTailRecord[] = turn(-60);
  let proved = true;
  let service: FerretsService | undefined;
  const now = () => instantFromEpochMs(START + ticks * TURN_WATCH_INTERVAL_MS);
  const fleet = await fleetOf(
    'your-turn',
    1,
    {},
    {
      registry: 'idle',
      turnObserved: async (ferret, seen) => await service?.turnObserved(ferret, seen),
      turnPassed: async (ferret, over) => await service?.turnPassed(ferret, over),
    },
  );
  Object.assign(fleet.harness, {
    transcriptTail: async () => (proved ? { kind: 'read' as const, records } : { kind: 'unresolved' as const }),
  });
  const id = [...fleet.records.keys()][0] as unknown as FerretId;
  const held = fleet.records.get(id);
  if (held === undefined) throw new Error('the fixture has its ferret');
  const registry = new FerretRegistry([{ ...held, state: registryState }]);
  const harness = new FakeHarness();
  const ports: FerretsPorts = {
    now,
    newId: () => ferretId('unused'),
    newName: () => 'unused',
    save: async () => {
      saves += 1;
    },
    saveTokens: async () => {},
    harness: () => harness,
    harnessKeys: () => [harness.key],
    runner: () => fleet.runner,
    decide: async () => ({ allow: true }),
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    changed: payload => void announced.push(FerretChangedPayloadSchema.parse(payload)),
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
  };
  service = new FerretsService(registry, new FerretTokenDirectory(), ports);
  return {
    fleet,
    registry,
    id,
    service,
    announced: (): (string | undefined)[][] =>
      announced.map(({ previous, state, change }) => [previous, state, change]),
    saves: () => saves,
    looks: () => fleet.runner.looked.length,
    writes: (added: readonly HarnessTailRecord[]) => {
      records = [...records, ...added];
      fleet.harness.grow(id);
    },
    /** Whether the transcript is known to be this ferret's: a new one's is not at first. */
    proves: (is: boolean) => {
      proved = is;
      fleet.harness.grow(id);
    },
    ticks: async (count: number) => {
      for (let n = 0; n < count; n += 1) {
        // One registry, as in the daemon: the watch reads the same record the service moves.
        const record = registry.get(id);
        if (record !== undefined) fleet.records.set(id, record);
        await fleet.tick(() => undefined, ticks);
        ticks += 1;
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
    },
  };
}

const BEGAN = ['idle', 'working', 'state'];
const ENDED = ['working', 'idle', 'state'];
/** Long enough for a quiet pane to wait its longest, 10 s. */
const QUIET = 30;

describe('a turn that began and ended between two looks', () => {
  test('is announced as begun and ended, once, with one write and not one look more', async () => {
    const w = await world();
    const still = await world();
    await w.ticks(QUIET);
    await still.ticks(QUIET);
    expect(w.announced()).toEqual([]);

    // Written since the last look, before the next one: a transcript is never ahead of the clock.
    w.writes(turn(QUIET * 2 - 3));
    await w.ticks(QUIET);
    await still.ticks(QUIET);

    expect(w.announced()).toEqual([BEGAN, ENDED]);
    expect(w.saves()).toBe(1);
    expect(w.registry.get(w.id)?.state).toBe('idle');
    // The rest that begins now is a new one: whoever reads since when the ferret rests reads the time of this end.
    expect(Date.parse(w.registry.get(w.id)?.stateAt ?? '')).toBeGreaterThan(Date.parse(at(QUIET * 2 - 2)));
    expect(w.looks()).toBe(still.looks());
  });

  test('each such turn is announced by itself', async () => {
    const w = await world();
    await w.ticks(2);
    w.writes(turn(2.5));
    await w.ticks(QUIET);
    w.writes(turn(QUIET * 2 + 1));
    await w.ticks(QUIET);
    expect(w.announced()).toEqual([BEGAN, ENDED, BEGAN, ENDED]);
  });

  test('the end of a launch’s first turn, told before its transcript could be read, is not told again when it can', async () => {
    const w = await world();
    w.proves(false);
    await w.ticks(1);
    // The launch settles: the registry says `working`, and the whole first turn lies between two looks.
    const held = w.registry.get(w.id);
    if (held === undefined) throw new Error('the fixture has its ferret');
    w.registry.put({ ...held, state: 'working', stateAt: at(0.2) });
    w.writes(turn(0.5));
    await w.ticks(3);
    expect(w.announced()).toEqual([ENDED]);

    w.proves(true);
    await w.ticks(QUIET);
    expect(w.announced()).toEqual([ENDED]);

    w.writes(turn(QUIET * 2 + 1));
    await w.ticks(QUIET);
    expect(w.announced()).toEqual([ENDED, BEGAN, ENDED]);
  });

  test('a ferret the registry already says is at work (a launch) only ends', async () => {
    const w = await world('working');
    await w.service.turnPassed(w.id, at(0));
    expect(w.announced()).toEqual([ENDED]);
  });

  test('a stopped ferret, one that is gone and one that moved on since the turn was over are left as they are', async () => {
    const stopped = await world('stopped');
    await stopped.service.turnPassed(stopped.id, at(0));
    await stopped.service.turnPassed(ferretId('gone'), at(0));
    expect(stopped.announced()).toEqual([]);

    const moved = await world();
    await moved.service.turnPassed(moved.id, '2000-01-01T00:00:00.000Z');
    expect(moved.announced()).toEqual([]);
  });
});

import { describe, it } from 'bun:test';
import should from 'should';
import {
  type InterruptWatch,
  type LivenessSample,
  type LivenessTarget,
  WardenLivenessMonitor,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const TICK_MS = 30_000;

const target: LivenessTarget = { id: 's1', status: 'running', turn: 1, mode: 'auto', waiting: false };
const sample: LivenessSample = {
  paneHash: 'same',
  transcriptHash: 'same',
  model: { at: new Date(NOW - 3_600_000).toISOString() },
};

/** A monitor on a clock the test moves, over a ferret that never changes and an outage floor the test sets. */
function world(options: { floor?: () => number | undefined; interrupted?: () => ReadonlyMap<string, InterruptWatch> }) {
  const w = { now: NOW, count: 0 };
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async () => sample,
      nowMs: () => w.now,
      monotonicMs: () => w.now,
      ...(options.floor === undefined ? {} : { silenceFloor: async () => options.floor?.() }),
    },
    TICK_MS / 1000,
  );
  monitor.arm();
  return {
    monitor,
    w,
    tick: async (): Promise<string[]> => {
      const interrupted = options.interrupted?.();
      const events = await monitor.tick({ nudgeAllowed: true, ...(interrupted === undefined ? {} : { interrupted }) });
      for (const event of events) if (event.kind === 'nudge') monitor.nudgeSent('s1', 'send-1', true);
      w.count += 1;
      w.now += TICK_MS;
      return events.map(event => event.kind);
    },
    rest: (): void => {
      monitor.rest();
      w.count += 1;
      w.now += TICK_MS;
    },
  };
}

/** Ticks 0-8 look, 9-27 are the outage (skipped), then looking goes on to tick 60; answers `<tick>:<kind>`. */
async function throughOutage(w: ReturnType<typeof world>): Promise<string[]> {
  const seen: string[] = [];
  const look = async (): Promise<void> => {
    const tick = w.w.count;
    for (const kind of await w.tick()) seen.push(`${String(tick)}:${kind}`);
  };
  for (let i = 0; i < 9; i += 1) await look();
  for (let i = 0; i < 19; i += 1) w.rest();
  while (w.w.count < 60) await look();
  return seen;
}

describe('a ferret quiet through an outage', () => {
  it('should count its silence from the end of the outage, so nothing is due the moment the network returns', async () => {
    const w = world({ floor: () => NOW + 28 * TICK_MS });
    const seen = await throughOutage(w);
    // Five minutes after the network came back (tick 28), not at once.
    should(seen[0]).equal('38:nudge');
  });

  it('should be nudged AT ONCE after the outage without that floor: the silence it never had', async () => {
    const seen = await throughOutage(world({}));
    should(seen[0]).equal('28:nudge');
  });

  it('should keep its own silence when it is longer than the outage floor says (the floor never shortens one)', async () => {
    const seen = await throughOutage(world({ floor: () => NOW - 3_600_000 }));
    should(seen[0]).equal('28:nudge');
  });

  it('should keep the monitor from reading as stalled, or the next tick as late, while ticks are skipped', async () => {
    const skipped = world({});
    for (let i = 0; i < 30; i += 1) skipped.rest();
    should(skipped.monitor.stalled()).be.false();
    const unrested = world({});
    unrested.w.now += 30 * TICK_MS;
    should(unrested.monitor.stalled()).be.true();
  });
});

describe('the five quiet minutes after an Escape', () => {
  const pressed = (): ReadonlyMap<string, InterruptWatch> =>
    new Map([['s1', { phase: 'pressed', pressedAt: new Date(NOW).toISOString(), messaged: 'delivered' }]]);

  it('should not count the time an outage skipped as the ferret’s silence', async () => {
    const w = world({ interrupted: pressed });
    for (let i = 0; i < 9; i += 1) await w.tick();
    for (let i = 0; i < 40; i += 1) w.rest();
    const after = await w.tick();
    should(after).not.containEql('unanswered');
    let seen: string[] = [];
    for (let i = 0; i < 12; i += 1) seen = [...seen, ...(await w.tick())];
    should(seen).containEql('unanswered');
  });

  it('should start the five minutes again when an outage ended since they began: 4m30s accrued is not stop-eligible on the first tick back', async () => {
    let floor: number | undefined;
    const w = world({ interrupted: pressed, floor: () => floor });
    for (let i = 0; i < 9; i += 1) await w.tick();
    // The network was down and came back: the end of that outage is now.
    floor = w.w.now;
    should(await w.tick()).not.containEql('unanswered');
    let seen: string[] = [];
    for (let i = 0; i < 8; i += 1) seen = [...seen, ...(await w.tick())];
    should(seen).not.containEql('unanswered');
    for (let i = 0; i < 4; i += 1) seen = [...seen, ...(await w.tick())];
    should(seen).containEql('unanswered');
  });

  it('should keep counting when no outage has ended since it began', async () => {
    const w = world({ interrupted: pressed, floor: () => undefined });
    let seen: string[] = [];
    for (let i = 0; i < 12; i += 1) seen = [...seen, ...(await w.tick())];
    should(seen).containEql('unanswered');
  });
});

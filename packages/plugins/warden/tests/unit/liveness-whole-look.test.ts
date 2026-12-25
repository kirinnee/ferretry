import { describe, it } from 'bun:test';
import should from 'should';
import {
  type InterruptWatch,
  type LivenessSample,
  type LivenessTarget,
  WardenLivenessMonitor,
} from '../../daemon/lib/index.ts';

// A look that is not whole (the screen alone) has no model's time: the monitor reads it as a look that could not read the transcript.
// So a ferret whose state is judged on what it READ, an open Escape episode first, must always be given the whole look.
const NOW = Date.parse('2026-12-18T18:00:00.000Z');
const TICK_MS = 15_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const target: LivenessTarget = { id: 's1', status: 'running', turn: 1, mode: 'auto', waiting: false };
const pressed = (): ReadonlyMap<string, InterruptWatch> =>
  new Map([['s1', { phase: 'pressed', pressedAt: iso(NOW), messaged: 'delivered' } as InterruptWatch]]);

/** A ferret that is silent from the start; the port gives the model's time only on a whole look, as the real one does. */
function world(options: { readonly interrupted?: boolean } = {}) {
  const asked: boolean[] = [];
  let now = NOW;
  let mono = 1_000;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async (_target, callOptions): Promise<LivenessSample> => {
        asked.push(callOptions?.whole === true);
        const sample: LivenessSample = { paneHash: 'same', transcriptHash: 'same', subprocessAlive: false };
        return callOptions?.whole === true ? { ...sample, model: { at: iso(NOW - 3_600_000) } } : { paneHash: 'same' };
      },
      receipt: async () => true,
      nowMs: () => now,
      monotonicMs: () => mono,
    },
    TICK_MS / 1000,
    30,
  );
  monitor.arm();
  return {
    asked,
    async run(ticks: number): Promise<string[]> {
      const seen: string[] = [];
      for (let index = 0; index < ticks; index += 1) {
        const events = await monitor.tick({
          nudgeAllowed: true,
          ...(options.interrupted === true ? { interrupted: pressed() } : {}),
        });
        seen.push(...events.map(event => `${index}:${event.kind}`));
        now += TICK_MS;
        mono += TICK_MS;
      }
      return seen;
    },
  };
}

describe('which look the monitor asks for', () => {
  it('should ask for the whole look for a ferret with an open Escape episode, and call it unanswered after five minutes', async () => {
    // Arrange
    const w = world({ interrupted: true });

    // Act: ten minutes of silence at a look every 15 s.
    const seen = await w.run(40);

    // Assert: every look was whole, and the five minutes filled up (a count of 300 s needs twenty looks at 15 s).
    should(w.asked.every(whole => whole)).equal(true);
    should(seen.filter(entry => entry.endsWith(':unanswered')).length).be.above(0);
  });

  it('should leave the cheap look possible for a ferret with no open episode and a recent sign of life', async () => {
    // Arrange: nothing waits on it and it has not been quiet for ninety seconds.
    const w = world();

    // Act
    await w.run(3);

    // Assert: the first looks may be the screen alone (the monitor asked for whole only once it had been quiet for 90 s).
    should(w.asked.slice(0, 3)).eql([false, false, false]);
  });

  it('should ask for the whole look once a ferret has been quiet for ninety seconds, so no question or nudge rests on a stale read', async () => {
    // Arrange
    const w = world();

    // Act: three minutes of silence.
    await w.run(12);

    // Assert: whole from the look after ninety seconds of quiet (look 7 at 15 s a look).
    should(w.asked.slice(0, 6).every(whole => !whole)).equal(true);
    should(w.asked.slice(8).every(whole => whole)).equal(true);
  });
});

/** WHEN Auto looks for a better way than the relay (`app/carriers/ascent.ts`): the waits, the falls and the fresh starts. */
import { describe, expect, test } from 'bun:test';
import {
  ANEW_EVERY_MS,
  Ascent,
  CARRIED_MS,
  FELL_AGAIN_MS,
  LOOK_AGAIN_MS,
  type LookOutcome,
  NOBODY_YET_MS,
  SETTLE_MS,
  SLOW_AGAIN_MS,
  SLOW_ANSWER_MS,
} from '../../../app/carriers/ascent.ts';

const M = 'machine';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/** A page on the relay whose clock the test moves; `finds` is what every look comes to. */
function page(finds: LookOutcome | (() => Promise<LookOutcome>)) {
  let now = 0;
  const timers: { at: number; run: () => void }[] = [];
  const looks: number[] = [];
  const signals: AbortSignal[] = [];
  const moves: string[] = [];
  const state = { seen: true, relayed: true, finds, home: async () => true };
  const ascent = new Ascent({
    now: () => now,
    after: (ms, run) => void timers.push({ at: now + ms, run }),
    seen: () => state.seen,
    wanted: () => state.relayed,
    look: async (_id, signal) => {
      looks.push(now);
      signals.push(signal);
      return typeof state.finds === 'function' ? await state.finds() : state.finds;
    },
    move: (_id, to) => {
      moves.push(to);
      state.relayed = false;
    },
    homeAnswers: async () => await state.home(),
    leave: () => {
      moves.push('back');
      state.relayed = true;
    },
  });
  const until = async (at: number): Promise<void> => {
    for (;;) {
      await settle();
      const next = timers.filter(timer => timer.at <= at).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      timers.splice(timers.indexOf(next), 1);
      now = Math.max(now, next.at);
      next.run();
    }
    now = at;
    await settle();
  };
  /** WebRTC dies, and the relay carries the page again. */
  const falls = async (): Promise<void> => {
    ascent.fell(M);
    state.relayed = true;
    ascent.consider(M);
    await settle();
  };
  return { ascent, state, looks, signals, moves, until, falls, now: () => now };
}

const HOUR = 3_600_000;

describe('looking for a better way', () => {
  test('nothing found: again after 30 s, 2 min, and then every 10 min, whatever asks in between', async () => {
    const p = page('nothing');
    for (let i = 0; i < 5; i += 1) p.ascent.consider(M);
    await p.until(1_000);
    for (let i = 0; i < 5; i += 1) p.ascent.consider(M);
    await p.until(HOUR);
    expect(p.looks.slice(0, 5)).toEqual([0, 30_000, 150_000, 750_000, 1_350_000]);
    expect(p.looks.length).toBeLessThanOrEqual(3 + HOUR / (LOOK_AGAIN_MS.at(-1) ?? 1));
    expect(p.moves).toEqual([]);
  });

  test('a look that throws found nothing', async () => {
    const p = page(async () => {
      throw new Error('broken');
    });
    p.ascent.consider(M);
    await p.until(LOOK_AGAIN_MS[0]);
    expect(p.looks).toEqual([0, LOOK_AGAIN_MS[0]]);
  });

  test('nobody to ask through yet is no failed look: asked a second later, and the count is untouched', async () => {
    const p = page('nobody');
    p.ascent.consider(M);
    await p.until(NOBODY_YET_MS);
    p.state.finds = 'nothing';
    await p.until(2 * NOBODY_YET_MS + LOOK_AGAIN_MS[0]);
    expect(p.looks).toEqual([0, 1_000, 2_000, 32_000]);
  });

  test('found: the page moves once, and nothing more is looked for', async () => {
    const p = page('webrtc');
    p.ascent.consider(M);
    await p.until(HOUR);
    expect([p.looks, p.moves]).toEqual([[0], ['webrtc']]);
    expect(p.ascent.onWebRtc(M)).toBe(true);
  });

  test('the way back is asked once at a time, and a line that became quick meanwhile is not left', async () => {
    const p = page('webrtc');
    const slow = SLOW_ANSWER_MS + 1;
    const answers = [Promise.withResolvers<boolean>(), Promise.withResolvers<boolean>()];
    let asked = 0;
    p.state.home = async () => await (answers[asked++]?.promise ?? false);
    p.ascent.consider(M);
    for (const at of [5_000, 10_000, 15_000, 20_000]) {
      await p.until(at);
      p.ascent.answered(M, slow, false);
    }
    expect(asked).toBe(1);
    p.ascent.answered(M, 100, false);
    answers[0]?.resolve(true);
    await settle();
    expect(p.moves).toEqual(['webrtc']);
    expect(p.ascent.onWebRtc(M)).toBe(true);

    // An unpaired machine is not moved by an answer that comes late.
    for (const at of [25_000, 30_000]) {
      await p.until(at);
      p.ascent.answered(M, slow, false);
    }
    expect(asked).toBe(2);
    p.ascent.forget(M);
    answers[1]?.resolve(true);
    await settle();
    expect(p.moves).toEqual(['webrtc']);
  });

  test('a way back that does not answer, or throws, counts as nothing: asked again after 30 s', async () => {
    const p = page('webrtc');
    const asked: number[] = [];
    p.state.home = async () => {
      asked.push(p.now());
      if (asked.length === 1) return false;
      if (asked.length === 2) throw new Error('no such address');
      return true;
    };
    p.ascent.consider(M);
    for (let at = 5_000; at <= 80_000; at += 5_000) {
      await p.until(at);
      p.ascent.answered(M, SLOW_ANSWER_MS + 1, false);
      await settle();
    }
    expect(asked).toEqual([10_000, 40_000, 70_000]);
    expect(p.moves).toEqual(['webrtc', 'back']);
  });

  test('answers that stay slow end it like a fall: tried again after 30 s, and after the second time half an hour', async () => {
    const p = page('webrtc');
    const slow = SLOW_ANSWER_MS + 1;
    p.ascent.answered(M, slow, false);
    p.ascent.consider(M);
    await p.until(10_000);
    // Together, or with a quick one between them, slow answers are no slow line.
    p.ascent.answered(M, slow, false);
    await p.until(10_000 + SLOW_AGAIN_MS - 1);
    p.ascent.answered(M, slow, false);
    await p.until(15_000);
    p.ascent.answered(M, SLOW_ANSWER_MS, false);
    await p.until(20_000);
    p.ascent.answered(M, slow, false);
    expect(p.moves).toEqual(['webrtc']);

    await p.until(20_000 + SLOW_AGAIN_MS);
    p.ascent.answered(M, slow, false);
    await settle();
    expect(p.moves).toEqual(['webrtc', 'back']);
    expect(p.ascent.onWebRtc(M)).toBe(false);
    // What is still answered over the connection it left says nothing more.
    p.ascent.answered(M, slow, false);
    p.ascent.consider(M);
    await p.until(24_000 + FELL_AGAIN_MS[0]);
    expect(p.moves).toEqual(['webrtc', 'back', 'webrtc']);

    p.ascent.answered(M, slow, false);
    await p.until(p.now() + SLOW_AGAIN_MS);
    p.ascent.answered(M, slow, false);
    await settle();
    p.ascent.consider(M);
    const left = p.now();
    await p.until(left + (FELL_AGAIN_MS[1] ?? 0) - 1);
    expect(p.moves).toEqual(['webrtc', 'back', 'webrtc', 'back']);
    await p.until(left + (FELL_AGAIN_MS[1] ?? 0));
    expect(p.moves.at(-1)).toBe('webrtc');
  });

  test('WebRTC that falls every two minutes moves the page at most twice an hour', async () => {
    const p = page('webrtc');
    p.ascent.consider(M);
    for (let at = 120_000; at <= HOUR; at += 120_000) {
      await p.until(at);
      if (p.ascent.onWebRtc(M)) await p.falls();
    }
    // The opening move, one 30 s after the first fall, and then one each half hour.
    expect(p.moves).toHaveLength(3);
    const perHour = (from: number) => p.looks.filter(at => at > from && at <= from + HOUR).length;
    await p.until(HOUR);
    expect(perHour(0)).toBe(2);
  });

  test('one that carried ten minutes was a good one: its fall is a first fall again', async () => {
    const p = page('webrtc');
    p.ascent.consider(M);
    await p.until(1_000);
    await p.falls();
    await p.until(1_000 + FELL_AGAIN_MS[0]);
    expect(p.moves).toHaveLength(2);
    await p.until(1_000 + FELL_AGAIN_MS[0] + CARRIED_MS);
    await p.falls();
    await p.until(p.now() + FELL_AGAIN_MS[0]);
    expect(p.moves).toHaveLength(3);
  });

  test('a tunnel the page had moved to and lost counts as a fall too', async () => {
    const p = page('tunnel');
    p.ascent.consider(M);
    await settle();
    expect(p.ascent.onWebRtc(M)).toBe(false);
    p.state.relayed = true;
    p.ascent.consider(M);
    await p.until(FELL_AGAIN_MS[0] - 1);
    expect(p.looks).toHaveLength(1);
    await p.until(FELL_AGAIN_MS[0]);
    expect(p.looks).toHaveLength(2);
  });

  test('another network starts it over, but a network that wobbles does so once a minute', async () => {
    const p = page('nothing');
    p.ascent.consider(M);
    await p.until(200_000);
    expect(p.looks).toEqual([0, 30_000, 150_000]);
    p.ascent.anew(M);
    await p.until(200_000 + SETTLE_MS);
    expect(p.looks).toHaveLength(4);
    // Ten changes in the next half minute: none of them makes it look before its time.
    for (let i = 1; i <= 10; i += 1) {
      await p.until(205_000 + i * 2_000);
      p.ascent.anew(M);
    }
    expect(p.looks).toHaveLength(4);
    await p.until(200_000 + ANEW_EVERY_MS);
    p.ascent.anew(M);
    await p.until(200_000 + ANEW_EVERY_MS + SETTLE_MS);
    expect(p.looks.at(-1)).toBe(200_000 + ANEW_EVERY_MS + SETTLE_MS);
  });

  test('a page nobody looks at looks for nothing, a minute away costs nothing, and it looks when it is seen', async () => {
    const p = page('nothing');
    p.state.seen = false;
    p.ascent.consider(M);
    await p.until(HOUR);
    expect(p.looks).toEqual([]);
    p.state.seen = true;
    p.ascent.shown();
    await p.until(HOUR + SETTLE_MS);
    expect(p.looks).toEqual([HOUR + SETTLE_MS]);
  });

  test('unlocked: an offer the locked machine refused is made again at once; after a fall it still waits', async () => {
    const p = page('nothing');
    p.ascent.consider(M);
    await p.until(5_000);
    p.state.finds = 'webrtc';
    p.ascent.again(M);
    await settle();
    expect(p.looks).toEqual([0, 5_000]);
    await p.falls();
    p.ascent.again(M);
    await settle();
    expect(p.looks).toHaveLength(2);
  });

  test('forgotten during a look: the look is called off and moves nobody', async () => {
    const found = Promise.withResolvers<LookOutcome>();
    const p = page(() => found.promise);
    p.ascent.consider(M);
    p.ascent.forget(M);
    expect(p.signals[0]?.aborted).toBe(true);
    found.resolve('webrtc');
    await p.until(HOUR);
    expect(p.moves).toEqual([]);
    // Nothing is known of a machine nobody asked about.
    p.ascent.again('other');
    p.ascent.anew('other');
    p.ascent.fell('other');
    p.ascent.forget('other');
    expect(p.ascent.onWebRtc('other')).toBe(false);
  });
});

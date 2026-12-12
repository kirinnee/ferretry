import { describe, expect, test } from 'bun:test';
import { OfflineTurn, stitchWindow, type OfflineRuntime } from '../../../daemon/lib/engine/offline-turn.ts';

/** The words of a turn on the engines that cannot stream: when the first ones show, how long they keep coming, and how a window is stitched. */

const RATE = 16_000;
const UNIT = 640; // 40 ms
const unit = new Float32Array(UNIT);

/** A fake whole-take decode that says one numbered word per second of audio it was given, and takes `cost` ms on the fake clock. */
function rig(runtime: OfflineRuntime, cost = () => 10) {
  const clock = { now: 0 };
  const decoded: number[] = [];
  let running = 0;
  let overlap = 0;
  const turn = new OfflineTurn({
    runtime,
    nowMs: () => clock.now,
    abandon: () => undefined,
    transcribe: async samples => {
      decoded.push(samples.length / RATE);
      running += 1;
      overlap = Math.max(overlap, running);
      clock.now += cost();
      running -= 1;
      return { text: `heard ${Math.round(samples.length / RATE)}`, decodeMs: cost(), realTimeFactor: 0 };
    },
  });
  /** Pushes `seconds` of speech in 40 ms units, letting each decode answer between units. */
  const speak = async (seconds: number): Promise<string[]> => {
    const shown: string[] = [];
    for (let at = 0; at < seconds * RATE; at += UNIT) {
      const words = await turn.push(unit);
      if (words !== undefined) shown.push(words);
      await Promise.resolve();
      await Promise.resolve();
    }
    return shown;
  };
  return { turn, speak, decoded, clock, overlap: () => overlap };
}

describe('the interim words of an offline turn', () => {
  test('the first interim words come after 0.6 s of speech, not 1.2 s', async () => {
    const { speak, decoded } = rig('native');
    await speak(0.5);
    expect(decoded).toEqual([]);
    await speak(0.2);
    expect(decoded.length).toBe(1);
    expect(decoded[0]).toBeCloseTo(0.6, 1);
  });

  test('on native the words keep coming for the whole turn: a 14 s turn shows at least 9 interims (no freeze past 5 s)', async () => {
    const { speak, decoded } = rig('native');
    const shown = await speak(14);
    expect(decoded.length).toBeGreaterThanOrEqual(9);
    expect(shown.length).toBeGreaterThanOrEqual(9);
  });

  test('past 12 s only the last 8 s is decoded', async () => {
    const { speak, decoded } = rig('native');
    await speak(16);
    expect(Math.max(...decoded)).toBeLessThanOrEqual(12.1);
    expect(decoded.filter(length => length < 12 && length > 7.9).length).toBeGreaterThan(0);
    expect(decoded.slice(-1)[0]).toBeCloseTo(8, 1);
  });

  test("WebAssembly keeps today's 5 s cap: no decode starts after 5 s", async () => {
    const { speak, decoded } = rig('wasm');
    await speak(14);
    expect(decoded.length).toBeGreaterThan(0);
    expect(Math.max(...decoded)).toBeLessThanOrEqual(5.1);
  });

  test('a decode that took over 1 s makes the next tick wait, and decodes are never queued behind a running one', async () => {
    const slow = rig('native', () => 1500);
    await slow.speak(8);
    const fast = rig('native');
    await fast.speak(8);
    expect(slow.decoded.length).toBeLessThan(fast.decoded.length);
    expect(slow.overlap()).toBe(1);
  });

  test('the whole turn is still decoded once at finish', async () => {
    const { turn, speak, decoded } = rig('native');
    await speak(14);
    const before = decoded.length;
    const done = await turn.finish();
    expect(decoded.length).toBe(before + 1);
    expect(decoded.slice(-1)[0]).toBeCloseTo(14, 1);
    expect(done.text).toBe('heard 14');
  });
});

describe('stitching a window onto the words so far', () => {
  test('the window replaces the words it repeats, so no word is doubled', () => {
    const before = 'one two three four five six seven eight nine ten';
    expect(stitchWindow(before, 'six seven eight nine ten eleven twelve')).toBe(
      'one two three four five six seven eight nine ten eleven twelve',
    );
  });

  test('a window whose first word was cut at its edge still finds the seam', () => {
    const before = 'please fix the login redirect and run the tests again now';
    expect(stitchWindow(before, 'redirect and run the tests again now and push it')).toBe(
      'please fix the login redirect and run the tests again now and push it',
    );
    expect(stitchWindow(before, 'ogin redirect and run the tests again now and push it')).toBe(
      'please fix the login redirect and run the tests again now and push it',
    );
  });

  test("the window's newer wording of the overlap wins", () => {
    expect(stitchWindow('a b c d e voice mode this code', 'd e voice mode, the code is')).toBe(
      'a b c d e voice mode, the code is',
    );
  });

  test('a long phrase after a revised opening is not repeated (the seam is found past the opening)', () => {
    const before =
      'We should move the configuration behind the proxy before restarting both services and checking incoming traffic';
    const window =
      'Some configurations get placed behind the proxy before restarting both services and checking incoming traffic tomorrow';
    expect(stitchWindow(before, window)).toBe(
      'We should move the configuration behind the proxy before restarting both services and checking incoming traffic tomorrow',
    );
  });

  test('a long opening that agrees on nothing is still appended, not matched on a short chance', () => {
    expect(stitchWindow('one two three the end', 'a b c d e f g h i the end')).toBe(
      'one two three the end a b c d e f g h i the end',
    );
  });

  test('one matching word far into the window never cuts either side (round 2: a single last-word match at lead eight)', () => {
    expect(
      stitchWindow(
        'We should restart the service tomorrow and check logs',
        'Ask Alex whether the new build can ship tomorrow',
      ),
    ).toBe('We should restart the service tomorrow and check logs Ask Alex whether the new build can ship tomorrow');
    // a two-word chance match behind a long lead is no seam either
    expect(stitchWindow('we should restart the service tomorrow and check logs', 'a b c d e f g h i the service')).toBe(
      'we should restart the service tomorrow and check logs a b c d e f g h i the service',
    );
  });

  test('a repeated phrase that begins after more than eight new words is not said twice, and the lead re-hears earlier audio so the old words stay (round 2)', () => {
    const before =
      'We should move the configuration behind the proxy before restarting both services and checking incoming traffic';
    const window =
      'Let us ask Taylor to check if production can wait behind the proxy before restarting both services and checking incoming traffic tomorrow';
    expect(stitchWindow(before, window)).toBe(
      'We should move the configuration behind the proxy before restarting both services and checking incoming traffic tomorrow',
    );
  });

  test('a window that starts after everything heard is appended', () => {
    expect(stitchWindow('hello there', 'general kenobi')).toBe('hello there general kenobi');
  });

  test('an empty side leaves the other', () => {
    expect(stitchWindow('', 'hi there')).toBe('hi there');
    expect(stitchWindow('hi there', '')).toBe('hi there');
  });
});

import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder, type Rig } from '../../support/daemon/speaker-rig.ts';

/**
 * THE OWNER'S OWN STOP must keep working with the lock on. The page cuts the reply from the LIVE words of the open turn, so the
 * lock may filter only what is SENT (the final turn), never what reaches the snapshot while the turn is open.
 */

const LONG = 'x'.repeat(900);

/** A call with the machine's reply voice, locked on the caller (or with the lock off), and a long reply playing. */
const playing = async (lock: 'on' | 'off', words: () => string) => {
  const fake = new FakeEmbedder();
  const r = await rig({ speaker: fake, reply: spoken().reply, words });
  r.start({ ...chat, reply: 'machine', speaker: lock });
  await r.talk(1_500);
  if (lock === 'on') {
    await turn(r, fake, CALLER);
    expect(r.snapshot().speaker?.lock).toBe('locked');
  }
  r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
  await r.talk(1_000);
  return { r, fake };
};

/** Units (frames) from `from` to the first snapshot whose words carry `text`; -1 when none does. */
const unitsToWords = (r: Rig, from: number, text: string): number => {
  const at = r
    .snapshots()
    .findIndex((snapshot, index) => index >= from && snapshot.words?.text.includes(text) === true);
  return at < 0 ? -1 : at - from;
};

describe('speaker lock: the owner stops the reply', () => {
  test('a 0.6 s "Stop." over a playing reply reaches the snapshot as fast with the lock on as off, and settles as the bare stop', async () => {
    const result: Record<string, { units: number; last: unknown }> = {};
    for (const lock of ['off', 'on'] as const) {
      const { r, fake } = await playing(lock, () => 'Stop.');
      fake.voice = CALLER;
      const from = r.snapshots().length;
      await r.talk(600, true);
      await r.talk(2_500);
      result[lock] = { units: unitsToWords(r, from, 'Stop'), last: r.snapshot().last };
    }
    expect(result.off?.units).toBeGreaterThanOrEqual(0);
    expect(result.on?.units).toBeGreaterThanOrEqual(0);
    expect(result.on?.units).toBeLessThanOrEqual(result.off?.units as number);
    expect(result.on?.last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
    expect(result.off?.last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
  });

  test("a stop said right after another voice's window (the reply heard back) still reaches the live words, as with the lock off", async () => {
    const result: Record<string, number> = {};
    const outcome: Record<string, unknown> = {};
    for (const lock of ['off', 'on'] as const) {
      let said = 'the reply goes on';
      const { r, fake } = await playing(lock, () => said);
      fake.voice = OTHER; // the reply's own voice, heard back: the first window of the turn is another voice
      const from = r.snapshots().length;
      await r.talk(2_600, true);
      said = 'the reply goes on Stop.';
      fake.voice = CALLER;
      await r.talk(900, true);
      result[lock] = unitsToWords(r, from, 'Stop');
      await r.talk(3_000);
      outcome[lock] = r.snapshot().last?.outcome;
    }
    expect(result.off).toBeGreaterThanOrEqual(0);
    expect(result.on).toBeGreaterThanOrEqual(0);
    expect(result.on).toBeLessThanOrEqual(result.off as number);
    // The turn settles as it does with the lock off.
    expect(outcome.on).toBe(outcome.off);
  });
});

describe('speaker lock: a spotter-only stop is not the caller’s', () => {
  const portFake = () => {
    const port = {
      hit: undefined as { keyword: string; agoS: number } | undefined,
      async feed() {
        const hit = port.hit;
        port.hit = undefined;
        return hit;
      },
      async reset() {},
      close() {},
    };
    return port;
  };
  /** Locked on the caller, a long reply playing, the keyword spotter on; `said` is what the engine writes for every turn. */
  const lockedWithSpotter = async (said: string) => {
    const fake = new FakeEmbedder();
    const port = portFake();
    const r = await rig({ speaker: fake, reply: spoken().reply, words: () => said, spotter: async () => port });
    r.start({ ...chat, reply: 'machine', speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    expect(r.snapshot().speaker?.lock).toBe('locked');
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    return { r, fake, port };
  };

  test('another voice over the reply with a HOLD ON heard just after its turn opens cuts nothing: no stop word reaches the snapshot', async () => {
    const { r, fake, port } = await lockedWithSpotter('the weight will change tomorrow');
    fake.voice = OTHER;
    const from = r.snapshots().length;
    await r.talk(200, true);
    port.hit = { keyword: 'HOLD_ON', agoS: 0.1 };
    await r.talk(2_000, true);
    await r.talk(3_000);
    const words = r
      .snapshots()
      .slice(from)
      .map(snapshot => snapshot.words?.text ?? '');
    expect(words.some(text => /hold on/iu.test(text))).toBe(false);
    expect(r.snapshot().last?.code).not.toBe('stop_word');
  });

  test('the caller’s own recognised "Stop." still cuts as before, with the spotter on', async () => {
    const { r, fake } = await lockedWithSpotter('Stop.');
    fake.voice = CALLER;
    const from = r.snapshots().length;
    await r.talk(600, true);
    await r.talk(2_500);
    expect(unitsToWords(r, from, 'Stop')).toBeGreaterThanOrEqual(0);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'stop_word' });
  });
});

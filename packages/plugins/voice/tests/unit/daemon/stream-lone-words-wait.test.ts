import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame, encodeSpeakerFrame } from '../../../contract/index.ts';
import type { FerretNow } from '../../../daemon/lib/stream/ferret-now.ts';
import { CALLER, FakeEmbedder, OTHER, type Rig, chat, rig, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * WHILE THE FERRET'S STATE IS ASKED ("okay": an answer or a nod?) nothing may get lost or go twice: the words are decoded and accepted,
 * but not sent, held or dropped yet. A call that ends then keeps them for Send; "It's me" tapped then waits for the turn to go its way.
 */

/** An answer that comes when the test says so. */
function later() {
  const answers: ((now: FerretNow) => void)[] = [];
  return {
    ferret: async () => await new Promise<FerretNow>(resolve => void answers.push(resolve)),
    asked: () => answers.length,
    answer: (now: FerretNow) => {
      for (const give of answers.splice(0)) give(now);
    },
  };
}
const spoken = (r: Rig) => r.sent.map(message => message.replace(/^.*\(voice\) /su, ''));

describe('a call that ends while the ferret is asked about', () => {
  async function call() {
    let heard = '';
    const wait = later();
    const kept: { turn: number; words: string }[] = [];
    const r = await rig({
      words: () => heard,
      shortWords: { sendAll: () => false, ferret: wait.ferret },
      kept: { keep: (_ferret, { turn: of, words }) => kept.push({ turn: of, words }) > 0, peek: () => undefined },
    });
    r.start({ ...chat, speaker: 'off', style: 'quick' });
    await r.talk(1_500);
    /** Says `words`, then pauses long enough for the turn to end; three of them fit in one wait of 3 s for more words. */
    const say = async (words: string): Promise<void> => {
      heard = words;
      await r.talk(480, true);
      await r.talk(1_000);
    };
    return { r, wait, kept, say };
  }

  test('its words are kept for Send, once, and a late answer sends nothing', async () => {
    const { r, wait, kept, say } = await call();
    await say('Okay.');
    expect(wait.asked()).toBe(1);
    r.stream.close();
    expect(kept).toEqual([{ turn: 1, words: 'Okay.' }]);
    wait.answer('waits');
    await r.talk(4_000);
    expect(spoken(r)).toEqual([]);
    expect(kept).toHaveLength(1);
  });

  test('the noise held before them is kept with them, as one', async () => {
    const { r, wait, kept, say } = await call();
    await say('Um.');
    await say('Okay.');
    expect(wait.asked()).toBe(1);
    r.stream.close();
    expect(kept).toEqual([{ turn: 2, words: 'Um. Okay.' }]);
  });

  test('an answer that comes in time puts everything back: held words wait on, and the next words take them along', async () => {
    const { r, wait, kept, say } = await call();
    await say('Um.');
    await say('S.');
    expect(wait.asked()).toBe(1);
    wait.answer('works'); // the letter is dropped, the noise before it still waits
    await r.talk(200);
    await say('fix the login');
    expect(r.snapshots().some(({ last }) => last?.turn === 2 && last.outcome === 'dropped')).toBe(true);
    expect(spoken(r)).toEqual(['Um. fix the login']);
    expect(kept).toEqual([]);
  });
});

describe('"It\'s me" tapped while the ferret is asked about, a too-short turn held before', () => {
  const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);

  /** A locked call with the lock's question open, a too-short "okay" held, and a second word waiting for the ferret's state. */
  async function call(second = 'sure') {
    const fake = new FakeEmbedder();
    const wait = later();
    let heard = 'please check the build';
    const r = await rig({
      speaker: fake,
      words: () => heard,
      shortWords: { sendAll: () => false, ferret: wait.ferret },
    });
    r.start({ ...chat, speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
    await r.talk(16_000);
    fake.voice = scoring(0.43);
    heard = 'okay';
    await r.talk(600, true);
    await r.talk(1_200);
    fake.voice = CALLER;
    heard = second;
    await r.talk(2_500, true);
    await r.talk(1_200);
    expect(wait.asked()).toBe(1); // once: the turn the lock holds asks nothing
    const before = r.sent.length;
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    const claimAll = async (): Promise<void> => {
      for (let of = 0; of < 12; of += 1) r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: of }));
      await r.talk(400);
    };
    const times = (): number =>
      spoken(r)
        .slice(before)
        .filter(message => message.includes('okay')).length;
    return { r, wait, claimAll, times, before };
  }

  test('a call that ends while a letter the lock could not judge is asked about offers nothing back', async () => {
    const fake = new FakeEmbedder();
    const wait = later();
    const kept: string[] = [];
    let heard = 'please check the build';
    const r = await rig({
      speaker: fake,
      words: () => heard,
      shortWords: { sendAll: () => false, ferret: wait.ferret },
      kept: { keep: (_ferret, { words }) => kept.push(words) > 0, peek: () => undefined },
    });
    r.start({ ...chat, speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    await r.talk(16_000);
    const before = r.sent.length;
    fake.voice = scoring(0.43);
    heard = 'S.';
    await r.talk(600, true);
    await r.talk(1_200);
    expect(wait.asked()).toBe(1);
    r.stream.close();
    wait.answer('waits');
    await r.talk(400);
    expect(kept).toEqual([]);
    expect(r.sent).toHaveLength(before);
  });

  test('a letter dropped after a too-short turn takes nothing from it: each can be sent by hand, once', async () => {
    const fake = new FakeEmbedder();
    let heard = 'please check the build';
    const r = await rig({
      speaker: fake,
      words: () => heard,
      shortWords: { sendAll: () => false, ferret: async () => 'works' },
    });
    r.start({ ...chat, speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    await r.talk(16_000);
    fake.voice = scoring(0.43);
    heard = 'okay so';
    await r.talk(600, true);
    await r.talk(1_200);
    fake.voice = CALLER;
    heard = 'S.';
    await r.talk(2_000, true);
    await r.talk(1_200);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
    await r.talk(6_000); // the too-short turn's own wait runs out
    expect(r.sent).toHaveLength(1);
    for (let round = 0; round < 2; round += 1) {
      for (let of = 0; of < 8; of += 1) r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: of }));
      await r.talk(400);
    }
    expect(spoken(r).slice(1).sort()).toEqual(['S.', 'okay so']);
  });

  test('the ferret waits: both words go as one message, and no claim sends the held one again', async () => {
    const { r, wait, claimAll, times } = await call();
    wait.answer('waits');
    await r.talk(1_000);
    expect(times()).toBe(1);
    await claimAll();
    expect(times()).toBe(1);
  });

  test('a letter that is dropped then: both words are shown unsent, the letter first, and each is sent by hand once', async () => {
    const { r, wait, claimAll, before } = await call('S.');
    const from = r.snapshots().length;
    wait.answer('works');
    await r.talk(1_000);
    const dropped = r
      .snapshots()
      .slice(from)
      .flatMap(({ last }) => (last?.outcome === 'dropped' ? [last.turn] : []));
    const [letter, held] = [...new Set(dropped)];
    expect(letter).toBeGreaterThan(held ?? Number.POSITIVE_INFINITY);
    expect(r.sent).toHaveLength(before);
    await claimAll();
    await claimAll();
    // The claims reach every turn still kept, the other voice's sentence from the start of the call too: that one is not looked at here.
    const sent = spoken(r)
      .slice(before)
      .filter(message => message !== 'please check the build');
    expect(sent.sort()).toEqual(['S.', 'okay']);
  });

  test('the ferret works: nothing goes by itself, also with later words, and one claim sends it once', async () => {
    const { r, wait, claimAll, times } = await call();
    wait.answer('works');
    await r.talk(6_000);
    expect(times()).toBe(0);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
    await claimAll();
    await claimAll();
    expect(times()).toBe(1);
  });
});

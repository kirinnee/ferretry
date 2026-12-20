import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { CALLER, FakeEmbedder, OTHER, chat, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * A KEYWORD-SPOTTER "STOP" IS KEPT WHILE THE LOCK IS LOCKED (final end-to-end review, P0-C). The caller says "Stop" over the reply,
 * the main decoder writes "S." (a fragment, dropped), and only the spotter heard the word: it must still stop the work, gated by
 * the lock like any other stop. Another voice's "stop" (a television) still stops nothing.
 */

const STOPS = '[interrupted: the person stopped you and said nothing else.';
const LONG = 'x'.repeat(900);

/** An embedder whose answers (each in the voice heard when the embed began) wait for `gate`: a window that resolves late. */
class HeldEmbedder extends FakeEmbedder {
  gate: Promise<void> | undefined;
  override async embed(samples: Float32Array): Promise<Float32Array> {
    const heard = await super.embed(samples);
    await this.gate;
    return heard;
  }
}

/** Locked on the caller, a long reply playing; the decoder writes what `said.text` holds. */
const locked = async (fake: FakeEmbedder = new FakeEmbedder()) => {
  const said = { text: 'please check the build' };
  const voice = spoken();
  const spotter = { hit: undefined as { keyword: string; agoS: number } | undefined };
  const port = {
    async feed() {
      const hit = spotter.hit;
      spotter.hit = undefined;
      return hit;
    },
    async reset() {},
    close() {},
  };
  const r = await rig({ speaker: fake, reply: voice.reply, words: () => said.text, spotter: async () => port });
  r.start({ ...chat, reply: 'machine' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  for (let line = 0; line < 3; line += 1) r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: line, text: LONG }));
  await r.talk(3_000); // the reply is playing and the spotter listens
  const stops = () => r.sent.filter(message => message.includes(STOPS));
  return { r, fake, said, spotter, stops };
};

describe('a spotter-only "stop" over the reply while locked', () => {
  test("the caller's: the work is stopped once, though the decoder wrote only a fragment", async () => {
    const { r, fake, said, spotter, stops } = await locked();
    said.text = 'S.';
    fake.voice = CALLER;
    await r.talk(800, 'strong');
    spotter.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.talk(400, 'strong');
    await r.talk(4_000);
    expect(r.logs.some(entry => entry.message === 'voice.stream.kws')).toBe(true); // the spotter did hear it
    expect(stops()).toHaveLength(1);
    await r.talk(6_000);
    expect(stops()).toHaveLength(1);
  });

  test("another voice's stops nothing", async () => {
    const { r, fake, said, spotter, stops } = await locked();
    said.text = 'S.';
    fake.voice = OTHER;
    await r.talk(800, true);
    spotter.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.talk(400, true);
    await r.talk(4_000);
    expect(r.logs.some(entry => entry.message === 'voice.stream.kws')).toBe(true);
    expect(stops()).toHaveLength(0);
  });
});

describe('a spotter-only "stop" is vouched by the window that covers it', () => {
  test('a turn with no speaker window at all (the embedder never answers): the work is not stopped', async () => {
    const { r, fake, said, spotter, stops } = await locked();
    said.text = 'S.';
    fake.voice = CALLER;
    fake.hangFrom = fake.calls.length + 1;
    await r.talk(800, 'strong');
    spotter.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.talk(400, 'strong');
    await r.talk(8_000);
    expect(r.logs.some(entry => entry.message === 'voice.stream.kws')).toBe(true);
    expect(stops()).toHaveLength(0);
  });

  test("an earlier window of the caller's does not vouch for another voice's stop later in the turn", async () => {
    const { r, fake, said, spotter, stops } = await locked();
    said.text = 'S.';
    fake.voice = CALLER;
    await r.talk(2_400, 'strong'); // the caller speaks first
    fake.voice = OTHER; // then a television, and the spotter hears its "stop"
    await r.talk(2_400, true);
    spotter.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.talk(400, true);
    await r.talk(4_000);
    expect(r.logs.some(entry => entry.message === 'voice.stream.kws')).toBe(true);
    expect(stops()).toHaveLength(0);
  });

  test("the caller's stop in a turn another voice opened cuts the reply audio too: live words and a `me` verdict arrive together", async () => {
    const { r, fake, said, spotter, stops } = await locked();
    said.text = 'S.';
    fake.voice = OTHER; // the television opens the turn
    await r.talk(2_400, true);
    fake.voice = CALLER;
    await r.talk(1_600, 'strong');
    spotter.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.talk(1_600, 'strong');
    await r.talk(4_000);
    expect(stops()).toHaveLength(1);
    const cut = r
      .snapshots()
      .some(
        snapshot =>
          snapshot.words?.final === false && /stop/iu.test(snapshot.words.text) && snapshot.speaker?.verdict === 'me',
      );
    expect(cut).toBe(true);
  });
});

describe('a pending spotter hit survives a later hit of another voice', () => {
  test("the owner stops, a television stops later, then the owner's window resolves: the work is stopped once", async () => {
    const held = new HeldEmbedder();
    const { r, fake, said, spotter, stops } = await locked(held);
    said.text = 'S.';
    const gate = Promise.withResolvers<void>();
    held.gate = gate.promise; // no window answers until both stops were heard
    fake.voice = CALLER;
    await r.talk(800, 'strong');
    spotter.hit = { keyword: 'STOP', agoS: 0.04 }; // the owner's
    await r.talk(1_000, 'strong');
    fake.voice = OTHER;
    await r.talk(1_500, true);
    spotter.hit = { keyword: 'STOP', agoS: 0.04 }; // a television's, a moment later
    await r.talk(400, true);
    gate.resolve();
    await r.talk(6_000);
    expect(stops()).toHaveLength(1);
  });
});

describe("an unvouched spotter hit is never published as the caller's words", () => {
  test("the caller opens a turn, a television says 'Stop' later: no snapshot carries those words, and the work goes on", async () => {
    const { r, fake, said, spotter, stops } = await locked();
    said.text = 'S.';
    fake.voice = CALLER;
    await r.talk(2_400, 'strong'); // the caller's own turn is open
    fake.voice = OTHER; // then the television, and the spotter hears its "stop"
    await r.talk(2_400, true);
    spotter.hit = { keyword: 'STOP', agoS: 0.04 };
    await r.talk(400, true);
    await r.talk(6_000);
    expect(r.logs.some(entry => entry.message === 'voice.stream.kws')).toBe(true);
    expect(r.snapshots().filter(snapshot => /stop/iu.test(snapshot.words?.text ?? ''))).toEqual([]);
    expect(stops()).toHaveLength(0);
  });
});

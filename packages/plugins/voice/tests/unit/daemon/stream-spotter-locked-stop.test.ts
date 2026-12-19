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

/** Locked on the caller, a long reply playing; the decoder writes what `said.text` holds. */
const locked = async () => {
  const said = { text: 'please check the build' };
  const fake = new FakeEmbedder();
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

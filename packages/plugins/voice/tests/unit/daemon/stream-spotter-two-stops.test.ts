import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { CALLER, FakeEmbedder, OTHER, chat, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * TWO SPOTTED STOPS IN ONE TURN, WINDOWS STILL OUT (speaker-lock review round 1, P1-1). The spotter hears HIS "Stop" and then a
 * television's before the speaker windows resolve. His is held whole by a window of his, the television's brushes it only. The work
 * stops ONCE if ANY spotted stop of the turn is held whole by him, whichever came last (the parent stopped once; a gate that proved only
 * the newest stop stopped it zero times). A television's stop alone stops nothing.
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

/** Locked on the caller, a long reply playing; the decoder writes a fragment, so only the spotter hears a stop. */
const locked = async (fake: FakeEmbedder) => {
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
  const r = await rig({ speaker: fake, reply: spoken().reply, words: () => 'S.', spotter: async () => port });
  r.start({ ...chat, reply: 'machine' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  for (let line = 0; line < 3; line += 1) r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: line, text: LONG }));
  await r.talk(3_000); // the reply is playing and the spotter listens
  return { r, fake, spotter, stops: () => r.sent.filter(message => message.includes(STOPS)) };
};

describe('a pending spotter stop survives a later stop of another voice', () => {
  test.each([
    ['both', true, true, 1],
    ['his only', true, false, 1],
    ['a television only', false, true, 0],
  ] as const)('whole word or brush: %s', async (_label, owner, tv, expected) => {
    const held = new HeldEmbedder();
    const { r, fake, spotter, stops } = await locked(held);
    const gate = Promise.withResolvers<void>();
    held.gate = gate.promise; // no window answers until both stops were heard
    const base = fake.calls.length;
    fake.voice = OTHER;
    fake.pick = call => (call - base - 1 === 0 ? CALLER : OTHER); // the first window is his, the rest a television's
    await r.talk(600, 'strong');
    if (owner) spotter.hit = { keyword: 'STOP', agoS: 0.32 };
    await r.talk(680, 'strong');
    if (tv) spotter.hit = { keyword: 'STOP', agoS: 0.4 };
    await r.talk(800, 'strong');
    gate.resolve();
    await r.talk(800, 'strong');
    await r.talk(6_000);
    expect(r.logs.filter(entry => entry.message === 'voice.stream.kws')).toHaveLength(Number(owner) + Number(tv));
    expect(stops()).toHaveLength(expected);
  });
});

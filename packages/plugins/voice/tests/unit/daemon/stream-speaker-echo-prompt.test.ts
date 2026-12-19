import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame, encodeSpeakerFrame } from '../../../contract/index.ts';
import { CALLER, FakeEmbedder, OTHER, THIRD, chat, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * SPEAKER LOCK, part 2, round 1 (e2e review): "near the reply" is decided PER WINDOW, from the window's own capture time, not from
 * where the turn began. A caller who answers a reply within its 2 s echo tail (people do, in about a second), or who barges in over it,
 * is still learned from for every window that is clear of the reply's sound and its tail.
 */

const LONG = 'x'.repeat(900); // ~9 s of reply

const call = async () => {
  const fake = new FakeEmbedder();
  const voice = spoken();
  const r = await rig({ speaker: fake, reply: voice.reply, words: () => 'the weight will change tomorrow' });
  r.start({ ...chat, reply: 'machine' });
  await r.talk(1_500);
  return { r, fake, voice };
};
type Rig = Awaited<ReturnType<typeof call>>['r'];

/** The reply's projected runs of sound (the stream's own), read to place a turn relative to the reply's end. */
const runOf = (r: Rig) => (r.stream as unknown as { replyOut: { runs: { start: number; end: number }[] } }).replyOut;

/** Plays one 9 s reply, then runs the (quiet) clock until the sound has played out, and `gapMs` past that. */
const replyThenGap = async (r: Rig, gapMs: number) => {
  r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
  await r.talk(1_000);
  const out = runOf(r);
  for (let spins = 0; spins < 400 && (out.runs.at(-1)?.end ?? 0) - (out.runs.at(-1)?.start ?? 0) < 9_000; spins += 1)
    await r.talk(40);
  while ((out.runs.at(-1)?.end ?? 0) > r.clock.nowMs()) await r.talk(40);
  await r.talk(gapMs);
};

describe('speaker lock: a caller who answers within the reply’s echo tail is still learned (per-window near)', () => {
  test('first turn under 3 s, a reply, the caller starts 1 s after it ends and talks 4 s: locked', async () => {
    const { r, fake } = await call();
    await turn(r, fake, CALLER, 1_800);
    expect(r.snapshot().speaker?.lock).toBe('learning');
    await replyThenGap(r, 1_000);
    await turn(r, fake, CALLER, 4_000);
    expect(r.snapshot().speaker?.lock).toBe('locked');
  });

  test('the same answer right on the reply’s last sound (no gap) still ends up locked', async () => {
    const { r, fake } = await call();
    await turn(r, fake, CALLER, 1_800);
    await replyThenGap(r, 0);
    await turn(r, fake, CALLER, 5_000);
    expect(r.snapshot().speaker?.lock).toBe('locked');
  });

  test('a caller who barges in over the reply with a 6 s sentence (the reply is cut): the windows after the reply’s tail enrol', async () => {
    const { r, fake } = await call();
    await turn(r, fake, CALLER, 1_800);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    fake.voice = CALLER;
    await r.talk(600, true); // speech begins over the reply
    r.stream.fromClient(encodeHushFrame()); // the page cuts the reply on the caller's words
    await r.talk(5_400, true);
    await r.talk(1_500);
    expect(r.snapshot().speaker?.lock).toBe('locked');
  });

  test('windows INSIDE the reply or its tail still teach nothing: the machine’s voice over the reply never becomes the print', async () => {
    const { r, fake } = await call();
    await turn(r, fake, CALLER, 1_800);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
    await r.talk(1_000);
    fake.voice = OTHER; // the reply's own voice heard back
    await r.talk(5_000, true);
    await r.talk(1_500);
    expect(r.snapshot().speaker?.lock).toBe('learning');
  });
});

describe('speaker lock: re-learning is not held up by the machine’s own sentence', () => {
  test('"It’s me", then the new caller answers the relearn sentence at once: learned again', async () => {
    let said = (who: Float32Array): string =>
      who === THIRD ? 'tv host one' : who === OTHER ? 'tv host two' : 'owner words';
    const fake = new FakeEmbedder();
    const voice = spoken();
    const r = await rig({ speaker: fake, reply: voice.reply, words: () => said(fake.voice) });
    r.start({ ...chat, reply: 'machine' });
    await r.talk(1_500);
    await turn(r, fake, THIRD);
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
    await r.talk(1_000);
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(300); // the machine says "Say a sentence so I can learn your voice."; the caller answers over its tail
    expect(r.snapshot().speaker?.lock).toBe('learning');
    said = () => 'owner words';
    await turn(r, fake, CALLER, 6_000, 'strong'); // 2 s of it is the sentence's tail; the rest is clear
    expect(r.snapshot().speaker?.lock).toBe('locked');
  });
});

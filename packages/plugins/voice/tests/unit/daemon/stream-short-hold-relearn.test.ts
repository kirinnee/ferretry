import { describe, expect, test } from 'bun:test';
import { encodeSpeakerFrame } from '../../../contract/index.ts';
import { CALLER, OTHER, chat, rig, turn, FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * "IT'S ME" (re-learn) LEAVES NOTHING HELD BEHIND (final end-to-end review, P0-B). A too-short turn the lock held (V2) was judged
 * against the print that "It's me" then throws away; after the reset the new caller's next sentence must go alone, never joined to
 * a fragment from before it.
 */

/** A voice whose cosine to the caller (the fake print) is `score`. */
const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);

describe('"It\'s me" with a short turn held', () => {
  test("the new caller's next sentence is sent alone, not joined to the held fragment", async () => {
    const fake = new FakeEmbedder();
    let heard = 'please check the build';
    const r = await rig({ speaker: fake, words: () => heard });
    r.start({ ...chat, speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(1);
    // Another voice, twice: the lock asks who is speaking.
    await turn(r, fake, OTHER, 3_000);
    await turn(r, fake, OTHER, 3_000);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked', ask: 0 });
    await r.talk(16_000);
    // A short turn that scores as the caller's is held for the next turn.
    fake.voice = scoring(0.43);
    heard = 'okay so';
    await r.talk(600, true);
    await r.talk(1_200);
    expect(r.sent).toHaveLength(1);
    // "It's me": the print is thrown away and learned again.
    r.stream.fromClient(encodeSpeakerFrame({ t: 'speaker', ask: 0, answer: 'me' }));
    await r.talk(200);
    heard = 'we ship it today';
    await turn(r, fake, OTHER, 4_000, 'strong');
    await r.talk(1_500);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('we ship it today');
    expect(r.sent[1]).not.toContain('okay so');
  });
});

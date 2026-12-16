import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * THE OWNER'S "STOP." IS NEVER DROPPED `speaker_unsure` (real-sound gate, run 10): the reply was hushed an instant before the
 * owner spoke (the page cut it, or a sent message replaced it), so the daemon's projection of the reply said "not playing" at
 * the onset and the short-turn rule had no stop-word branch for it. A turn of stop words that began over the reply, or just
 * after its sound (the tail the echo rules already use), settles as it would with the lock off.
 */

const LONG = 'x'.repeat(900);

/** Locked on the caller, a long reply playing for a second, then the page hushes it (a cut, as the barge does). */
const hushed = async (lock: 'on' | 'off', said = 'Stop.') => {
  const fake = new FakeEmbedder();
  const heard = { text: 'Stop.' };
  const r = await rig({ speaker: fake, reply: spoken().reply, words: () => heard.text });
  r.start({ ...chat, reply: 'machine', speaker: lock });
  await r.talk(1_500);
  if (lock === 'on') await turn(r, fake, CALLER);
  r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
  await r.talk(1_000);
  r.stream.fromClient(encodeHushFrame());
  heard.text = said;
  return { r, fake };
};

describe('speaker lock: a stop word is never dropped unsure', () => {
  test('"Stop." said just after the reply was hushed, in a voice the lock does not know, settles as with the lock off', async () => {
    const result: Record<string, unknown> = {};
    for (const lock of ['off', 'on'] as const) {
      const { r, fake } = await hushed(lock);
      fake.voice = OTHER;
      await r.talk(600, true);
      await r.talk(2_500);
      result[lock] = r.snapshot().last?.outcome;
    }
    expect(result.off).toBe('sent');
    expect(result.on).toEqual(result.off);
  });

  test('other words said in that voice just after the reply are still dropped by the lock', async () => {
    const { r, fake } = await hushed('on', 'please check the build');
    fake.voice = OTHER;
    await r.talk(600, true);
    await r.talk(2_500);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'speaker_unsure' });
  });
});

describe('speaker lock: it never lets an echo through that the echo rules would drop', () => {
  const LINE = '…from Cedar Hall, which hosts the chess club every Thursday evening.';
  /** The reply's own words heard back, the first of them in another voice (the reply's) and the last in the caller's. */
  const echoed = async (lock: 'on' | 'off') => {
    const fake = new FakeEmbedder();
    const r = await rig({
      speaker: fake,
      reply: spoken().reply,
      timed: [
        ['From', 100],
        ['Cedar', 500],
        ['Hall', 2_600],
      ],
    });
    r.start({ ...chat, reply: 'machine', speaker: lock });
    await r.talk(1_500);
    if (lock === 'on') await turn(r, fake, CALLER);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LINE }));
    await r.talk(1_000);
    fake.voice = OTHER;
    await r.talk(2_000, true);
    fake.voice = CALLER;
    await r.talk(1_500, true);
    await r.talk(2_500);
    return r;
  };

  test('a turn the lock trims to its last word is still dropped as the echo it is', async () => {
    const off = await echoed('off');
    const on = await echoed('on');
    expect(off.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    expect(on.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    expect(on.sent).toHaveLength(1); // only the enrolment turn went to the ferret
  });
});

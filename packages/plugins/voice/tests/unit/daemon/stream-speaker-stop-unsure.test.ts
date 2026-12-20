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
  test('"Stop." said just after the reply was hushed, in a voice the lock does not know, is NOT the caller\'s stop: with the lock off it is sent, locked it is dropped', async () => {
    const result: Record<string, unknown> = {};
    for (const lock of ['off', 'on'] as const) {
      const { r, fake } = await hushed(lock);
      fake.voice = OTHER;
      await r.talk(600, true);
      await r.talk(2_500);
      result[lock] = r.snapshot().last?.outcome;
      if (lock === 'on') expect(r.sent).toHaveLength(1); // only the enrolment turn: no stop and wait for a voice that is not the caller's
    }
    expect(result.off).toBe('sent');
    expect(result.on).toBe('dropped');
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

describe('speaker lock: the whole heard text is read for an echo too', () => {
  const LINE = '…from Cedar Hall, which hosts the chess club every Thursday evening.';
  /**
   * The caller's voice holds the first seconds of the turn and another voice the rest: the engine heard "Hall" in the caller's
   * stretch and "which hosts" in the other's, so the lock keeps ONE word, below the two the echo check needs. Heard whole, the
   * words are a run of the reply that just played.
   */
  const timed: [string, number][] = [
    ['Hall', 200],
    ['which', 4_200],
    ['hosts', 4_800],
  ];
  const trimmed = async (lock: 'on' | 'off') => {
    const fake = new FakeEmbedder();
    const r = await rig({ speaker: fake, reply: spoken().reply, timed });
    r.start({ ...chat, reply: 'machine', speaker: lock });
    await r.talk(1_500);
    if (lock === 'on') await turn(r, fake, CALLER);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LINE }));
    await r.talk(1_000);
    fake.voice = CALLER;
    fake.stretchVoice = CALLER;
    await r.talk(3_800, true);
    fake.voice = OTHER;
    await r.talk(4_000, true);
    await r.talk(2_500);
    return r;
  };
  const checked = (r: Awaited<ReturnType<typeof trimmed>>): number[] =>
    r.logs.filter(entry => entry.message === 'voice.stream.echo_checked').map(entry => Number(entry.fields?.words));

  test('words the lock trims below the echo minimum are dropped as the echo the whole text is, and never sent', async () => {
    const r = await trimmed('on');
    // The lock really cut the turn to its first word: the matcher read "Hall" and then the three words heard.
    expect(checked(r)).toEqual([1, 3]);
    expect(r.snapshots().some(snapshot => snapshot.last?.outcome === 'dropped' && snapshot.last.code === 'echo')).toBe(
      true,
    );
    expect(r.logs.filter(entry => entry.message === 'voice.stream.echo_dropped')).toHaveLength(1);
    expect(r.sent).toHaveLength(1); // only the enrolment turn went to the ferret
  });

  test('with the lock off nothing is trimmed: the turn is read once and dropped as the same echo', async () => {
    const r = await trimmed('off');
    expect(checked(r)).toEqual([3]);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    expect(r.sent).toHaveLength(0);
  });

  test('a word of the caller that the reply never said is not an echo, whole or trimmed', async () => {
    const fake = new FakeEmbedder();
    const r = await rig({
      speaker: fake,
      reply: spoken().reply,
      timed: [
        ['Parking', 200],
        ['which', 4_200],
        ['hosts', 4_800],
      ],
    });
    r.start({ ...chat, reply: 'machine', speaker: 'on' });
    await r.talk(1_500);
    await turn(r, fake, CALLER);
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LINE }));
    await r.talk(1_000);
    fake.voice = CALLER;
    fake.stretchVoice = CALLER;
    await r.talk(3_800, true);
    fake.voice = OTHER;
    await r.talk(4_000, true);
    await r.talk(2_500);
    expect(r.snapshot().last?.code).not.toBe('echo');
  });
});

describe('speaker lock off: the over-reply check reads the turn once', () => {
  test('the heard text is normalised as the turn text is, so the matcher is counted once', async () => {
    const fake = new FakeEmbedder();
    // Padded as an engine may write it: the turn text is trimmed, the whole must be trimmed the same way.
    const r = await rig({ speaker: fake, reply: spoken().reply, words: () => '  Hall parking is free  ' });
    r.start({ ...chat, reply: 'machine', speaker: 'off' });
    await r.talk(1_500);
    r.stream.fromClient(
      encodeSpeakFrame({ t: 'speak', id: 0, text: 'The talk is at Cedar Hall, which hosts the chess club.' }),
    );
    await r.talk(1_000);
    await r.talk(1_500, true);
    await r.talk(2_500);
    const checked = r.logs.filter(entry => entry.message === 'voice.stream.echo_checked');
    expect(checked).toHaveLength(1);
    expect(checked[0]?.fields).toMatchObject({ words: 4 });
  });
});

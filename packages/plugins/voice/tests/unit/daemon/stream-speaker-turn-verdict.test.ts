import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame } from '../../../contract/index.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder } from '../../support/daemon/speaker-rig.ts';

/**
 * P1-3: THE PAGE GATES A STOP ON THE VERDICT OF THE TURN, NOT OF ITS FIRST WINDOW. A TV (or the reply's own echo) opens a turn over
 * the reply; the caller says "Stop." a second and a half later. The verdict the snapshot carries must follow the turn: `me` once a
 * window scored as the caller (>= bareStopScore), so the page can pause and cut the reply AUDIO; a turn that stays another voice's
 * never reaches `me`. The WORK is still the daemon's call (one stop-and-wait, only when the caller's windows vouch for it).
 */

const LONG = 'x'.repeat(900);
const REPLY = 'the reply goes on';

/** Locked on the caller, a long reply playing; the engine writes "Stop." for the caller's voice and the reply's words for any other. */
const playing = async () => {
  const fake = new FakeEmbedder();
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    words: voice => (voice === CALLER ? 'Stop.' : REPLY),
  });
  r.start({ ...chat, reply: 'machine', speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
  await r.talk(1_000);
  return { r, fake, before: r.sent.length, turn: r.snapshot().turn };
};

/** The verdicts published for turns after `turn` (the enrolment turn's own verdict rides the snapshots until the next one opens). */
const verdicts = (r: Awaited<ReturnType<typeof playing>>['r'], from: number, after: number) =>
  r
    .snapshots()
    .slice(from)
    .filter(snapshot => snapshot.turn > after)
    .map(snapshot => ({ state: snapshot.state, verdict: snapshot.speaker?.verdict }));

describe('speaker lock: the verdict follows the turn', () => {
  test('another voice opens a turn over the reply and the caller says "Stop." 1.5 s later: the verdict moves to \'me\' while the turn is open, and ONE stop-and-wait goes', async () => {
    const { r, fake, before, turn: enrolled } = await playing();
    const from = r.snapshots().length;
    fake.voice = OTHER;
    await r.talk(2_000, true);
    expect(verdicts(r, from, enrolled).at(-1)).toMatchObject({ state: 'hearing', verdict: 'other' });
    fake.voice = CALLER;
    await r.talk(1_500, 'strong');
    const open = verdicts(r, from, enrolled).filter(each => each.state === 'hearing');
    expect(open.at(-1)?.verdict).toBe('me');
    await r.talk(4_000);
    expect(r.sent).toHaveLength(before + 1);
    expect(r.sent[before]).toContain('[interrupted:');
    await r.talk(6_000);
    expect(r.sent).toHaveLength(before + 1);
  });

  test("another voice alone over the reply for the whole turn is never 'me' and nothing is sent", async () => {
    const { r, fake, before, turn: enrolled } = await playing();
    const from = r.snapshots().length;
    fake.voice = OTHER;
    await r.talk(6_000, true);
    await r.talk(4_000);
    expect(verdicts(r, from, enrolled).some(each => each.verdict === 'me')).toBe(false);
    expect(r.sent).toHaveLength(before);
  });
});

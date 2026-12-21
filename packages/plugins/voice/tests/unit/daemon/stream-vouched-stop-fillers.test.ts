import { describe, expect, test } from 'bun:test';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { busyFerret } from '../../support/daemon/busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * THE OWNER'S STOP WITH A FILLER IS A STOP, NOT AN UNFINISHED SENTENCE (the final speaker-lock review, P0-1, a regression of the page's
 * work stop). Locked, the page leaves the WORK stop to the machine, and the machine acts when the turn ends. "Hold on." ("on"), "Stop, uh."
 * and "Wait, um." end in a word that reads as an open sentence, so they were HELD for more speech: the work ended 4.2 s after the voice
 * began (1.0 s with the lock off), and a TV turn ending inside that hold took the vouch, so the stop went plain: no interrupt at all.
 * A vouched stop word (with fillers only) is never held; the REAL `VoiceStream` against a ferret that stays busy.
 */

/** Locked on the caller, the ferret busy in silence; the next voice heard says `said` (the TV, `OTHER`, says "buy now"). */
const world = async () => {
  const ferret = busyFerret();
  const fake = new FakeEmbedder();
  const said = { text: 'please check the build' };
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    words: voice => (voice === OTHER ? 'buy now' : said.text),
    send: async (message, sendId, options) =>
      await conversationSend(ferret.conversation)('ferret', message, sendId, options),
  });
  r.start({ ...chat, speaker: 'on', reply: 'machine' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  await r.talk(16_000);
  ferret.work();
  return { r, ferret, fake, said };
};

describe('a vouched bare stop with a filler is never held for more speech', () => {
  for (const text of ['Hold on.', 'Stop, uh.', 'Wait, um.'])
    for (const tv of [false, true])
      test(`${text} (TV after: ${tv}): the work ends within 2 s, once, as a send-now`, async () => {
        const w = await world();
        w.said.text = text;
        w.fake.voice = CALLER;
        let at: number | undefined;
        let ms = 0;
        const step = async (n: number, loud: boolean): Promise<void> => {
          for (let i = 0; i < n; i += 200) {
            await w.r.talk(200, loud);
            ms += 200;
            if (at === undefined && w.ferret.state.interrupts > 0) at = ms;
          }
        };
        await step(600, true);
        await step(1_400, false);
        expect(at).toBeDefined();
        expect(at).toBeLessThanOrEqual(2_000); // held for more speech it was 4.2 s
        if (tv) {
          w.fake.voice = OTHER; // a TV turn ends right after: it must not take the stop's vouch
          await step(1_000, true);
        }
        await step(8_000, false);
        expect(w.ferret.state.interrupts).toBe(1);
        expect(w.ferret.state.queued).toEqual([]); // never a plain, queued "(voice) Hold on."
      });

  test('an unfinished sentence is still held (lock locked): "Can you" waits for the rest', async () => {
    const w = await world();
    w.said.text = 'Can you';
    w.fake.voice = CALLER;
    await w.r.talk(600, true);
    await w.r.talk(1_400);
    expect(w.r.sent).toHaveLength(1); // only the enrolment turn went
    expect(w.ferret.state.interrupts).toBe(0);
  });
});

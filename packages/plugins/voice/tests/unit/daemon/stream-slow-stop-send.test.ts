import { describe, expect, test } from 'bun:test';
import { encodeInterruptedFrame, encodeSpeakFrame, type HeardWord } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { busyFerret } from '../../support/daemon/busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';
import { page } from '../../support/daemon/tv-turn.ts';

/**
 * ONE TURN, ONE INTERRUPT, EVEN WHEN THE TURN'S OWN SEND IS SLOW (review 3919 round 2, P0-2): the turn's send-now claims the owed stop at once, so the 1.2 s timer finds nothing owed. His whole stop word is
 * seen late in a turn the TV opened (the stop is OWED to the ferret for the page's 1.2 s bound). The turn is then accepted and its own
 * mixed-text send goes BEFORE that bound: it queued behind the busy ferret and cleared the owed stop, so the work was never stopped
 * (one queued "use main Stop.", 0 interrupts). Now that same send is the send-now (one message, one interrupt, the one-turn claim).
 * The REAL `VoiceStream`, the real page wiring, a native engine (word times) and a ferret that stays busy.
 */

const LONG = 'x'.repeat(900);
const word = (text: string, startMs: number, len = 300): HeardWord =>
  ({ text, startMs, lastMs: startMs, endMs: startMs + len }) as HeardWord;

/** Locked on the caller (the print), the ferret working, the reply playing; the engine hears `said.words` (by their end times). */
const world = async () => {
  const ferret = busyFerret();
  const fake = new FakeEmbedder();
  const gate = Promise.withResolvers<void>();
  const attempts: { id: string; now: boolean }[] = [];
  const said = { words: undefined as readonly HeardWord[] | undefined };
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    runtime: 'native',
    transcribe: samples => {
      const words = said.words?.filter(each => each.endMs <= samples.length / 16);
      return words === undefined
        ? { text: 'please check the build', decodeMs: 1, realTimeFactor: 0 }
        : { text: words.map(each => each.text).join(' '), words, decodeMs: 1, realTimeFactor: 0 };
    },
    send: async (message, sendId, options) => {
      attempts.push({ id: sendId, now: options?.now === true });
      if (message.includes('use main Stop.')) await gate.promise;
      return conversationSend(ferret.conversation)('ferret', message, sendId, options);
    },
  });
  r.start({ ...chat, speaker: 'on', reply: 'machine' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  await r.talk(16_000);
  ferret.work();
  r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
  await r.talk(1_000);
  /** The page as it is on a phone: its own work interrupt tells the machine (`interrupted`). */
  const told: number[] = [];
  const d = page(r, true, {
    interrupt: n => {
      told.push(n);
      ferret.interrupt();
      r.stream.fromClient(encodeInterruptedFrame({ t: 'interrupted', turn: n }));
    },
  });
  return { ferret, fake, said, r, d, told, attempts, gate };
};

describe('his late stop in an accepted turn closing before the page’s bound', () => {
  test.each([false, true])('the turn’s own slow send ends the work once (page pumping: %s)', async pumping => {
    const w = await world();
    w.said.words = [
      word('the', 0),
      word('game', 450),
      word('use', 1_600),
      word('main', 2_400),
      word('Stop.', 3_450, 300),
    ];
    w.fake.stretchVoice = CALLER; // stage 2 reads the stretch as his: the judge accepts the turn
    const base = w.fake.calls.length;
    w.fake.voice = OTHER;
    w.fake.pick = call => (call - base - 1 >= 1 ? CALLER : OTHER);
    for (let at = 0; at < 4_000; at += 200) {
      await w.r.talk(200, true);
      if (pumping) w.d.pump();
    }
    for (let at = 0; at < 6_000; at += 200) {
      await w.r.talk(200, false);
      if (pumping) w.d.pump();
    }
    w.ferret.work();
    w.gate.resolve();
    await w.r.talk(200, false);
    expect(w.r.snapshot().last).toMatchObject({ outcome: 'sent' });
    expect(w.ferret.state.interrupts).toBe(1); // the send-now ended the work: not a queued message
    expect(w.ferret.state.queued).toEqual([]);
    expect(w.r.sentIds.filter(id => id.includes(':stop:'))).toHaveLength(0); // one message: the turn's own, no second stop
    expect(w.attempts.filter(each => each.now)).toHaveLength(1); // one turn, one send-now: the timer's stop did not go under another id
  });
});

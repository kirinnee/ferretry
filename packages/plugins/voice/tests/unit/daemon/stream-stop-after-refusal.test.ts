import { describe, expect, test } from 'bun:test';
import { encodeInterruptedFrame, encodeSpeakFrame, type HeardWord } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { busyFerret } from '../../support/daemon/busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';
import { page } from '../../support/daemon/tv-turn.ts';

/**
 * A RETRY OF A WORK STOP IS NEVER A SECOND INTERRUPT (review 3919 round 3): the Mailbox presses stop BEFORE it delivers, and before it
 * looks at the send id, so a send-now that is refused AFTER the stop has already ended the work. Voice then gave the stop back and sent it
 * again as a send-now under another id (`spk123:stop:2`): the replacement work the ferret had started was interrupted too (two interrupts
 * for one turn). Now the claim is taken once: a retry of the stop goes PLAIN (no `now`), and the ferret still hears it.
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
      if (message.includes('use main Stop.')) {
        ferret.interrupt();
        await gate.promise;
        return { ok: false, code: 'send_refused' };
      }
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
  test.each([false, true])(
    'a refused send-now that already stopped the work is retried plain, never as a second interrupt (page pumping: %s)',
    async pumping => {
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
      expect(w.ferret.state.interrupts).toBe(1);
      w.ferret.work();
      w.gate.resolve();
      await w.r.talk(2_000, false);
      expect(w.r.snapshot().last).toMatchObject({ outcome: 'failed' });
      expect(w.ferret.state.interrupts).toBe(1); // the refused send-now had ended the work; the replacement work was left alone
      expect(w.attempts.filter(each => each.now).map(each => each.id)).toEqual(['spk123:2']); // one turn, one send-now
      expect(w.attempts.filter(each => each.id.includes(':stop:') && each.now)).toEqual([]); // the retry is plain, never another interrupt
      expect(w.attempts.filter(each => each.id.includes(':stop:'))).toHaveLength(1); // ...and it did go: the stop is not lost
      expect(w.ferret.state.queued).toHaveLength(1); // the plain stop waits for the next turn boundary
    },
  );
});

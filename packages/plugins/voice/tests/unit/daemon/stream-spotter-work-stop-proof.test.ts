import { describe, expect, test } from 'bun:test';
import { encodeSpeakFrame, type HeardWord } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { busyFerret } from '../../support/daemon/busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * THE SPOTTER'S STOP STOPS THE WORK ONLY ON THE ENGINE'S WHOLE-WORD PROOF (the final speaker-lock review, P1-1). A TV says "stop" over the
 * reply, ending just past the owner's own "Yeah." window: the lock trims the TV's word, the keyword spotter heard it too and put it
 * back, and a 200 ms brush with his window (`tiedToCaller`) stopped the WORK, which the engine's own path (`heldByCaller`: the whole
 * word in a window of his) never does. A spotted stop may still cut the AUDIO on the brush; the WORK needs the whole word.
 * The REAL `VoiceStream`, a native engine (word times), a ferret that stays busy and a fake spotter.
 */

const LONG = 'x'.repeat(900);
const word = (text: string, startMs: number, len = 300): HeardWord =>
  ({ text, startMs, lastMs: startMs, endMs: startMs + len }) as HeardWord;

const world = async () => {
  const ferret = busyFerret();
  const fake = new FakeEmbedder();
  const said = { words: undefined as readonly HeardWord[] | undefined };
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
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    runtime: 'native',
    spotter: async () => port,
    transcribe: samples => {
      const words = said.words?.filter(each => each.endMs <= samples.length / 16);
      return words === undefined
        ? { text: 'please check the build', decodeMs: 1, realTimeFactor: 0 }
        : { text: words.map(each => each.text).join(' '), words, decodeMs: 1, realTimeFactor: 0 };
    },
    send: async (message, sendId, options) =>
      await conversationSend(ferret.conversation)('ferret', message, sendId, options),
  });
  r.start({ ...chat, speaker: 'on', reply: 'machine' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  await r.talk(16_000);
  ferret.work();
  for (let id = 0; id < 3; id += 1) r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id, text: LONG }));
  await r.talk(3_000);
  return { ferret, fake, said, spotter, r };
};

describe('a stop only the spotter put back', () => {
  test.each([1_280, 1_360, 1_440])(
    'a TV stop that only brushes his "Yeah." window never stops the work (spotted at %i ms)',
    async at => {
      const w = await world();
      w.said.words = [word('Yeah.', 300), word('stop', 1_250, 400), word('that', 2_000), word('now', 2_600)];
      const base = w.fake.calls.length;
      w.fake.voice = OTHER;
      w.fake.pick = call => (call - base - 1 === 0 ? CALLER : OTHER);
      await w.r.talk(at, 'strong');
      w.spotter.hit = { keyword: 'STOP', agoS: 0.4 };
      await w.r.talk(1_600, 'strong');
      await w.r.talk(6_000, false);
      expect(w.ferret.state.interrupts).toBe(0);
      expect(w.ferret.state.queued).toEqual([]);
    },
  );

  test('his own stop the spotter heard, whole inside his windows, still stops the work once', async () => {
    const w = await world();
    w.said.words = [word('mm', 100, 400)]; // the engine never wrote the stop: only the spotter heard it
    w.fake.voice = CALLER;
    await w.r.talk(600, 'strong');
    w.spotter.hit = { keyword: 'STOP', agoS: 0.4 };
    await w.r.talk(1_600, 'strong');
    await w.r.talk(6_000, false);
    expect(w.ferret.state.interrupts).toBe(1);
  });
});

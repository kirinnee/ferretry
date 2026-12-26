import { describe, expect, test } from 'bun:test';
import { encodeInterruptedFrame, encodeSpeakFrame, type HeardWord } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { busyFerret } from '../../support/daemon/busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';
import { page } from '../../support/daemon/tv-turn.ts';

/**
 * HIS STOP INSIDE A TV'S TURN ACTS WHEN IT IS SEEN (the final speaker-lock review, P0-2). A TV keeps one turn open over the reply and the
 * owner says "Stop." inside it. Locked, the page leaves the work stop to the machine, which only acted when the TV's turn ENDED and only
 * for a turn it dropped: (a) a turn the judge ACCEPTED (a TV word or his own words kept) went as a plain queued message, 0 interrupts;
 * (b) a TV that never pauses held the turn open, so the stop landed at the turn's cap, 2 minutes later. Now the whole stop word, held by a
 * window of his by the engine's word times, ends the ferret's work at once, once for the turn. The REAL `VoiceStream`, the real page
 * wiring, a native engine (word times) and a ferret that stays busy.
 */

const LONG = 'x'.repeat(900);
const word = (text: string, startMs: number, len = 300): HeardWord =>
  ({ text, startMs, lastMs: startMs, endMs: startMs + len }) as HeardWord;

/** Locked on the caller (the print), the ferret working, the reply playing; the engine hears `said.words` (by their end times). */
const world = async () => {
  const ferret = busyFerret();
  const fake = new FakeEmbedder();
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
    send: async (message, sendId, options) =>
      await conversationSend(ferret.conversation)('ferret', message, sendId, options),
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
  return { ferret, fake, said, r, d, told };
};
type World = Awaited<ReturnType<typeof world>>;

/** The TV's turn (the voice of `OTHER`) with the owner's windows `mine` (window numbers, 0.75 s apart) where his stop word is. */
const run = async (w: World, mine: readonly number[], ms: number, onTick?: (at: number) => void): Promise<void> => {
  const base = w.fake.calls.length;
  w.fake.voice = OTHER;
  w.fake.pick = call => (mine.includes(call - base - 1) ? CALLER : OTHER);
  for (let at = 0; at < ms; at += 200) {
    await w.r.talk(200, true);
    w.d.pump();
    onTick?.(at + 200);
  }
};

describe('a turn the judge ACCEPTS: his stop inside it still ends the work, once', () => {
  const cases = [
    ['a TV word is kept with it', [word('rain', 1_400)]],
    ['his own words follow it', [word('use', 2_200), word('main', 2_550)]],
  ] as const;
  test.each(cases)('%s', async (_name, extra) => {
    const w = await world();
    w.said.words = [
      word('the', 0),
      word('game', 450),
      word('Stop.', 1_750, 400),
      ...extra,
      word('roars', 3_300),
      word('louder', 3_650),
    ].sort((a, b) => a.startMs - b.startMs);
    w.fake.stretchVoice = CALLER; // stage 2 reads the stretch of his windows as his: the judge accepts the turn
    await run(w, [1, 2], 4_000);
    for (let at = 0; at < 6_000; at += 200) {
      await w.r.talk(200, false);
      w.d.pump();
    }
    expect(w.r.snapshot().last).toMatchObject({ outcome: 'sent' }); // accepted, not dropped
    expect(w.ferret.state.interrupts).toBe(1); // the stop ended the work (not a queued message)
    expect(w.r.sentIds.filter(id => id.includes('-stop-'))).toHaveLength(1);
    expect(w.told).toEqual([]); // the page left the work stop to the machine (one turn, one interrupt)
  });
});

describe('a TV that never pauses: the stop acts when it is seen, not when the turn ends', () => {
  test('the stop said 2.5 s into the TV turn ends the work within 3 s of being said', async () => {
    const w = await world();
    const at = 2_500;
    const tv = Array.from({ length: 200 }, (_, i) => word('rain', i * 450)).filter(
      each => each.startMs + 300 < at || each.startMs > at + 1_200,
    );
    w.said.words = [...tv, word('Stop.', at, 400)].sort((a, b) => a.startMs - b.startMs);
    let stoppedAt: number | undefined;
    await run(w, [2, 3], 30_000, ms => {
      if (stoppedAt === undefined && w.ferret.state.interrupts > 0) stoppedAt = ms;
    });
    expect(stoppedAt).toBeDefined();
    expect(stoppedAt).toBeLessThanOrEqual(at + 3_000); // the turn is still open: it never ended
    expect(w.ferret.state.interrupts).toBe(1);
  }, 60_000);
});

describe('a TV word is never taken for his', () => {
  test('a stop word with none of his windows over it ends nothing', async () => {
    const w = await world();
    w.said.words = [
      word('the', 0),
      word('game', 450),
      word('Stop.', 1_750, 400),
      word('roars', 3_300),
      word('louder', 3_650),
    ];
    await run(w, [], 4_000); // every window is the TV's voice
    for (let at = 0; at < 6_000; at += 200) {
      await w.r.talk(200, false);
      w.d.pump();
    }
    expect(w.ferret.state.interrupts).toBe(0);
    expect(w.r.sentIds.filter(id => id.includes('-stop-'))).toHaveLength(0);
  });

  test('his window holds only part of the TV’s stop word: nothing ends the work', async () => {
    const w = await world();
    // his window 2 (1.5–3.0 s) covers 0.2 s of the TV's "Stop." (2.8–3.2 s): it ties the AUDIO cut, but holds the word only in part
    w.said.words = [
      word('the', 0),
      word('game', 450),
      word('Stop.', 2_800, 400),
      word('roars', 3_300),
      word('louder', 3_650),
    ];
    await run(w, [2], 4_500);
    for (let at = 0; at < 6_000; at += 200) {
      await w.r.talk(200, false);
      w.d.pump();
    }
    expect(w.ferret.state.interrupts).toBe(0);
  });
});

describe('one turn, one stop', () => {
  test('a TV turn the judge DROPS: the stop acted on when seen is not sent a second time at the turn’s end', async () => {
    const w = await world();
    w.said.words = [
      word('the', 0),
      word('game', 450),
      word('is', 900),
      word('rain', 1_400),
      word('Stop.', 1_750, 400),
      word('roars', 3_000),
      word('louder', 3_450),
    ];
    await run(w, [1, 2], 4_000);
    for (let at = 0; at < 6_000; at += 200) {
      await w.r.talk(200, false);
      w.d.pump();
    }
    expect(w.r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(w.ferret.state.interrupts).toBe(1);
    expect(w.r.sentIds.filter(id => id.includes('-stop-'))).toHaveLength(1); // every attempt counts, a retry of the same id too
  });
});

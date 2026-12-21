import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame, encodeInterruptedFrame } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { busyFerret } from '../../support/daemon/busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';
import { page } from '../../support/daemon/tv-turn.ts';

/**
 * "THAT WAS ME" ON A DROPPED BARE STOP IS A STOP (the final speaker-lock review, P2-3). His "Stop." was dropped as not clearly his (a
 * voice scoring under the bar) while the ferret works. His tap says it was his: it went as a plain "(voice) Stop." and queued behind
 * the work (0 interrupts). A claimed bare stop goes as the stop it is: a send-now through the one-turn claim, ending the active turn
 * once, never as queued text. The REAL `VoiceStream`, its send adapter, a ferret that stays busy and the page's own wiring.
 */

const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);

const droppedStop = async (said: string) => {
  const ferret = busyFerret();
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    words: () => heard,
    send: async (message, sendId, options) =>
      await conversationSend(ferret.conversation)('ferret', message, sendId, options),
  });
  r.start({ ...chat, speaker: 'on', reply: 'machine' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  await r.talk(16_000);
  ferret.work();
  const d = page(r, true, {
    interrupt: n => {
      ferret.interrupt();
      r.stream.fromClient(encodeInterruptedFrame({ t: 'interrupted', turn: n }));
    },
  });
  heard = said;
  fake.voice = scoring(0.36);
  for (let at = 0; at < 600; at += 200) {
    await r.talk(200, true);
    d.pump();
  }
  for (let at = 0; at < 2_000; at += 200) {
    await r.talk(200, false);
    d.pump();
  }
  const dropped = r.snapshot().last;
  return { ferret, r, d, dropped };
};

describe('"That was me" on his dropped bare stop while the ferret works', () => {
  test.each(['Stop.', 'Wait.'])('%s ends the ferret’s turn once, nothing queued', async said => {
    const { ferret, r, d, dropped } = await droppedStop(said);
    expect(dropped?.outcome).toBe('dropped');
    expect(ferret.state.interrupts).toBe(0);
    r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: r.snapshot().turn }));
    for (let at = 0; at < 2_000; at += 200) {
      await r.talk(200, false);
      d.pump();
    }
    expect(ferret.state.interrupts).toBe(1);
    expect(ferret.state.queued).toEqual([]);
    expect(ferret.state.delivered.at(-1)).toContain('[interrupted:'); // the stop and wait, not the words "(voice) Stop."
    expect(r.snapshot().speaker?.claims?.[0]?.outcome).toBe('sent');
  });

  test('a claimed sentence that is not a bare stop still queues behind the work', async () => {
    const { ferret, r, d } = await droppedStop('we ship the build today');
    r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: r.snapshot().turn }));
    for (let at = 0; at < 2_000; at += 200) {
      await r.talk(200, false);
      d.pump();
    }
    expect(ferret.state.interrupts).toBe(0);
    expect(ferret.state.queued).toHaveLength(1);
  });
});

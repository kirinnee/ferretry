import { describe, expect, test } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { busyFerret } from '../../support/daemon/busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, OTHER, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * THE OWNER'S STOP ENDS THE FERRET'S ACTIVE TURN AT ONCE (review round 2 of the page's work stop). With the lock `locked` the page never
 * stops the work for a bare stop word, so the DAEMON's send is the only stop: it must be a send-now, or a busy ferret keeps working
 * and the stop waits in the harness queue for the next turn boundary. The REAL `VoiceStream`, its send adapter (`conversationSend`),
 * and a ferret that stays busy behind Conversation's send contract (a plain send queues, a send-now interrupts): the assertion is on
 * the ferret's turn, not on a message being accepted. Another voice's "Stop" (the lock does not vouch for it) never interrupts it.
 */

const LONG = 'x'.repeat(900);

/** Locked on the caller after one owner turn and 16 s of quiet, the ferret now busy; the next words heard are `said`. */
const busy = async (said: string, voice: Float32Array) => {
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
  r.start({ ...chat, reply: 'machine', speaker: 'on' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.sent).toHaveLength(1);
  await r.talk(16_000);
  ferret.work(); // the turn the first message started is still running
  heard = said;
  fake.voice = voice;
  return { r, ferret };
};

type Busy = Awaited<ReturnType<typeof busy>>;
const SCENES: readonly [string, (b: Busy) => Promise<void>][] = [
  [
    'during silent work, no reply playing',
    async ({ r }) => {
      await r.talk(600, true);
      await r.talk(STOP_ALONE_MS + 3_000);
    },
  ],
  [
    'over the reply, the page never cuts',
    async ({ r }) => {
      r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
      await r.talk(1_000);
      await r.talk(600, true);
      await r.talk(STOP_ALONE_MS + 3_000);
    },
  ],
  [
    'after the page cut the reply audio',
    async ({ r }) => {
      r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
      await r.talk(1_000);
      for (let at = 0; at < 6_000 && r.snapshot().last?.outcome !== 'dropped'; at += 40) await r.talk(40, at < 600);
      r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, r.snapshot().last?.turn));
      await r.talk(STOP_ALONE_MS + 10_000);
    },
  ],
];

describe.each(['Stop.', 'Wait.'])('the owner says %p while the ferret is busy: its turn ends AT ONCE', said => {
  test.each(SCENES)('%s', async (_name, scene) => {
    const b = await busy(said, CALLER);
    await scene(b);
    expect(b.ferret.state.active).toBe(false); // the active turn was interrupted, not left to run to the next boundary
    expect(b.ferret.state.interrupts).toBe(1); // once, never a second
    expect(b.ferret.state.queued).toEqual([]); // and nothing waited behind the work
  });
});

describe('another voice’s "Stop." never ends the ferret’s turn', () => {
  test.each(SCENES)('%s', async (_name, scene) => {
    const b = await busy('Stop.', OTHER);
    await scene(b);
    expect(b.ferret.state.active).toBe(true);
    expect(b.ferret.state.interrupts).toBe(0);
    // The page's plain cut note may wait in the queue; the instruction to stop and wait never goes.
    expect(b.ferret.state.queued.filter(each => each.includes('[interrupted:'))).toEqual([]);
    expect(b.ferret.state.delivered.filter(each => each.includes('[interrupted:'))).toEqual([]);
  });
});

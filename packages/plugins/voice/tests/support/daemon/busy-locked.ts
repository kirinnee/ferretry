import { expect } from 'bun:test';
import { encodeHushFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { busyFerret } from './busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, rig, spoken, turn } from './speaker-rig.ts';

/**
 * A ferret that stays busy behind Conversation's real send contract, a stream locked on the caller, and the three places a bare stop
 * can fall (silent work, over the reply, after the page cut the reply audio). Shared by the stop-ends-busy-turn tests.
 */
const LONG = 'x'.repeat(900);

/** Locked on the caller after one owner turn and 16 s of quiet (`speaker: 'off'`: no lock), the ferret now busy; the next words heard are `said`. */
export const busy = async (
  said: string,
  voice: Float32Array,
  speaker: 'on' | 'off' | 'none' = 'on', // 'none': an older page that sends no `speaker` key (it never reads the lock)
  /** `false`: no owner turn first, so the lock is still LEARNING when the stop is said. */
  lockFirst = true,
) => {
  const ferret = busyFerret();
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    words: () => heard,
    send: async (message, sendId, sendOptions) =>
      await conversationSend(ferret.conversation)('ferret', message, sendId, sendOptions),
  });
  const { speaker: _on, ...noKey } = chat;
  r.start({ ...(speaker === 'none' ? noKey : { ...chat, speaker }), reply: 'machine' });
  await r.talk(1_500);
  if (lockFirst) {
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(1);
    await r.talk(16_000);
  }
  ferret.work(); // the turn the first message started is still running
  heard = said;
  fake.voice = voice;
  return { r, ferret, fake };
};

export type Busy = Awaited<ReturnType<typeof busy>>;
export const SCENES: readonly [string, (b: Busy) => Promise<void>][] = [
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

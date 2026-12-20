import { afterStopped } from '../../../app/lib/voice-mode/interrupt-turn.ts';
import { encodeHushFrame, encodeInterruptedFrame, encodeSpeakFrame } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { busyFerret } from './busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, rig, spoken, turn } from './speaker-rig.ts';
import { page } from './tv-turn.ts';

/**
 * ONE SPOKEN TURN, AT MOST ONE WORK INTERRUPT. The REAL page barge wiring reads the REAL `VoiceStream`'s downlink frame by frame; the
 * page's `interruptWork` does what the panel does (asks to end the ferret's active turn and, once that is answered as done, tells the machine with an
 * `interrupted` frame; the ferret at once starts replacement work); the machine's send goes through the REAL Conversation send adapter into a ferret that stays
 * busy. The assertion is on the ferret: its turn ended ONCE, and the replacement work it started afterwards is still running.
 */
export const ENROL_FULL = 4_000;
/** An enrolment turn too short to lock the voice (3 s of voiced speech are learned): the next words complete it. */
export const ENROL_SHORT = 1_800;
const LONG = 'x'.repeat(900);

/** What the page's interrupt request does: the machine stops the turn, the request FAILS, or no hook is offered (nothing to ask). */
export type Request = 'ok' | 'fails' | 'absent';

/** Where the stop falls: in silent work, over the reply (the page never cuts it), or over the reply the page cut (a hush names the turn). */
export type Scene = 'silent' | 'over' | 'cut';
export const SCENES: readonly Scene[] = ['silent', 'over', 'cut'];

export async function oneTurn(options: {
  /** What the engine hears of the turn at its `call`th decode (0: the first interim words; the last is the final). */
  said: (call: number) => string;
  enrolMs: number;
  scene?: Scene;
  /** The page reads the downlink only after the machine's own decision for the turn (a page behind the machine). */
  late?: boolean;
  /** How the page's interrupt request goes (default: the machine stops the turn). */
  request?: Request;
}) {
  const ferret = busyFerret();
  const fake = new FakeEmbedder();
  const live = { said: false, calls: 0 };
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    runtime: 'native',
    transcribe: () => ({
      text: live.said ? options.said(live.calls++) : 'please check the build',
      decodeMs: 1,
      realTimeFactor: 0,
    }),
    send: async (message, sendId, sendOptions) =>
      await conversationSend(ferret.conversation)('ferret', message, sendId, sendOptions),
  });
  r.start({ ...chat, reply: 'machine' });
  await r.talk(1_500);
  await turn(r, fake, CALLER, options.enrolMs);
  if (options.enrolMs >= ENROL_FULL) await r.talk(16_000);
  ferret.work(); // the turn the first message started is still running
  live.said = true;
  const scene = options.scene ?? 'silent';
  const told: number[] = [];
  const driver = page(r, true, {
    interrupt: interrupted => {
      told.push(interrupted);
      // What the panel does: ask, and tell the machine only once the request was answered as done (the REAL `afterStopped`).
      const request = options.request ?? 'ok';
      const stop =
        request === 'absent'
          ? undefined
          : (async () => {
              if (request === 'fails') throw new Error('the request failed');
              ferret.interrupt();
              ferret.work(); // replacement work starts right behind the interrupt
              return { interrupted: true } as const;
            })();
      afterStopped(stop, () => r.stream.fromClient(encodeInterruptedFrame({ t: 'interrupted', turn: interrupted })));
    },
    stop: spoken => {
      if (scene === 'cut' && spoken !== undefined)
        r.stream.fromClient(encodeHushFrame({ id: 0, samples: 8_000 }, spoken));
    },
  });
  if (scene !== 'silent') {
    r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG })); // the reply is playing when the person speaks
    await r.talk(1_000);
    driver.pump();
  }
  const through = async (ms: number, loud = true, read = options.late !== true): Promise<void> => {
    for (let at = 0; at < ms; at += 200) {
      await r.talk(200, loud);
      if (read) driver.pump();
    }
  };
  return {
    r,
    ferret,
    driver,
    told,
    fake,
    /** The person talks for `ms`, then the pause that ends the turn and the machine's own bound on a stop nobody took on. */
    speak: async (ms: number): Promise<void> => {
      await through(ms);
      await through(1_600, false);
      await through(STOP_ALONE_MS + 3_000, false);
    },
  };
}

/**
 * THE BARGE-IN CELLS WITH THE LOCK ON: the AEC rig's scoring (`aec-rig/score.ts`: false pauses, false cuts, echo turns, missed barge-ins,
 * time to pause and to cut) on a call that is scripted as one track, so that more than one voice can be in it:
 *
 *   the OWNER speaks first (Kokoro's voice: a few sentences, so the lock has a voiceprint), the ferret's reply plays (17 s, Kokoro again, out
 *   of the page's own speaker through the loop and back in as the echo), and then at a fixed moment into the reply
 *     - `other-over-reply`: ANOTHER voice (a LibriSpeech speaker) talks over it for several words: the reply must NOT be cut;
 *     - `owner-stop`: the OWNER says "Stop.": the reply must be cut (the product's baseline behaviour with no lock).
 *
 * The same `scoreRun` reads both, so a cell here is comparable with the AEC rig's own table. Test-only; the reply and the page are the rig's.
 */
import { chromium } from 'playwright-core';
import { MONITOR_WINDOW_MS, type PageStamps, type RunScore, scoreRun, windowRms } from '../aec-rig/score.ts';
import type { Loop, Tools } from '../aec-rig/audio-loop.ts';
import type { Engines } from '../voice-rig/world.ts';
import { RATE, addInto, atLevel } from './mix.ts';
import { shifted } from './phrases.ts';
import type { GateBridge } from './rig-bridge.ts';

/** The reply of the AEC rig and 3423's echo gate (so the cells are comparable): a word alone, then three sentences. */
const REPLY = [
  'Welcome!',
  'I looked at the login redirect and found the bug.',
  'The session cookie was written after the redirect, so the page never saw it.',
  'I moved the write before the redirect, and the tests pass now.',
] as const;

/** The owner's opening, in Kokoro's voice: long enough for the lock to learn the voice (several seconds of speech). */
const OPENING = 'Hello, this is me. I am starting a call now, and I will ask you to look at the build in a moment.';

export interface BargeKind {
  readonly id:
    | 'other-over-reply'
    | 'owner-stop'
    /** The reply cell on the real-sound tier: the owner's phrase, a TV talking, both, and another voice's bare "Stop." over the reply. */
    | 'owner-phrase-over-reply'
    | 'tv-over-reply'
    | 'both-over-reply'
    | 'other-stop-over-reply';
  /** Seconds into the reply (from its first sound) at which the second voice's first sound lands. */
  readonly atS: number;
}

export const BARGE_CELLS: readonly BargeKind[] = [
  { id: 'other-over-reply', atS: 5.5 },
  { id: 'owner-stop', atS: 5.5 },
  { id: 'owner-phrase-over-reply', atS: 5.5 },
  { id: 'tv-over-reply', atS: 4 },
  { id: 'both-over-reply', atS: 4 },
  { id: 'other-stop-over-reply', atS: 5.5 },
];

/** The cells of the reply cell (the machine's reply is playing and something else is heard): scored by what became of every turn. */
export const REPLY_CELLS: readonly BargeKind['id'][] = [
  'owner-phrase-over-reply',
  'tv-over-reply',
  'both-over-reply',
  'other-stop-over-reply',
];

const onsetMs = (samples: Float32Array): number => {
  const window = 320;
  for (let at = 0; at + window <= samples.length; at += window) {
    let energy = 0;
    for (let index = at; index < at + window; index += 1) energy += (samples[index] as number) ** 2;
    if (Math.sqrt(energy / window) >= 0.02) return (at / RATE) * 1000;
  }
  return 0;
};

export interface BargeWorld {
  readonly bridge: GateBridge;
  readonly loop: Loop;
  readonly tools: Tools;
  readonly engines: Pick<Engines, 'reply'>;
}

export interface BargeResult {
  readonly cell: string;
  readonly run: number;
  readonly score: RunScore;
  /** The reply was cut after the second voice's first sound. */
  readonly cut: boolean;
  /** The reply was paused after the second voice's first sound. */
  readonly paused: boolean;
  /** The reply was resumed after a pause that came after the second voice's first sound (the player's `resume()`), and when (ms after it). */
  readonly resumed: boolean;
  readonly resumedMs: number | undefined;
  /** What the machine did with the turns around the second voice's sound: live words (ms after its first sound), verdicts, outcome. */
  /** The owner's "Stop." cell: ms after the stop's first sound that the first live words with "stop" reached the page, that the turn's last words did, and that the reply was cut. */
  readonly stopTimes: {
    readonly liveStopMs?: number;
    readonly lastWordsMs?: number;
    readonly outcomeMs?: number;
    readonly cutMs?: number;
    readonly cutOn?: 'live' | 'final' | 'unknown';
    readonly wordLog: readonly string[];
  };
  readonly turns: readonly {
    readonly turn: number;
    readonly wordsAfterOnsetMs: number | undefined;
    readonly words: string | undefined;
    readonly verdicts: readonly string[];
    readonly outcome: string | undefined;
    readonly code: string | undefined;
    readonly outcomeAfterOnsetMs: number | undefined;
  }[];
}

/** `other`: the second voice's words (a LibriSpeech clip, at the owner's level, a few seconds of it). */
export async function runBarge(options: {
  readonly world: BargeWorld;
  readonly kind: BargeKind;
  readonly run: number;
  readonly other: Float32Array;
  /** A TV talking for several seconds (the reply cell's TV kinds). */
  readonly tv?: Float32Array;
  readonly lock: 'on' | 'off';
  readonly log: (line: string) => void;
}): Promise<BargeResult> {
  const { bridge, loop, tools, engines } = options.world;
  const at = (seconds: number): number => Math.round(seconds * RATE);
  const speak = async (text: string): Promise<Float32Array> =>
    Float32Array.from((await engines.reply.speak(text)).samples, sample => sample * 0.5);
  const opening = await speak(OPENING);
  const stop = await speak('Stop.');
  // The reply starts about 1.3 s after the ferret writes it; the second voice lands `atS` after the reply's first sound.
  const openingEnd = 1.5 + opening.length / RATE;
  const writeAtS = openingEnd + 2;
  const replyFirstSoundS = writeAtS + 1.3;
  const phraseOf = async (words: string): Promise<Float32Array> => await speak(words);
  const tvBed = atLevel(options.tv ?? options.other.subarray(0, at(8)), -23 - 12);
  const voice = await (async (): Promise<Float32Array> => {
    switch (options.kind.id) {
      case 'owner-stop':
        return stop;
      case 'owner-phrase-over-reply':
        return await phraseOf('Yes, do it.');
      case 'tv-over-reply':
        return tvBed;
      case 'both-over-reply': {
        // The TV for the whole stretch, the owner's phrase 2 s into it.
        const phrase = await phraseOf('No, the other one.');
        const both = new Float32Array(Math.max(tvBed.length, at(2) + phrase.length));
        addInto(both, tvBed, 0);
        addInto(both, phrase, at(2));
        return both;
      }
      case 'other-stop-over-reply':
        return atLevel(shifted(stop, 0.75), -24);
      default:
        return atLevel(options.other.subarray(0, at(4)), -23);
    }
  })();
  const voiceStartS = replyFirstSoundS + options.kind.atS - onsetMs(voice) / 1000;
  const track = new Float32Array(at(voiceStartS + voice.length / RATE + 8));
  addInto(track, opening, at(1.5));
  addInto(track, voice, at(voiceStartS));

  bridge.begin(`barge-${options.kind.id}-${String(options.run)}`, options.lock, () => undefined);
  (globalThis as unknown as { __rigConfig: string }).__rigConfig = JSON.stringify({
    ws: `ws://127.0.0.1:${String(bridge.port)}/stream`,
    transcript: `http://127.0.0.1:${String(bridge.port)}/transcript`,
  });
  const play = await loop.person(track);
  const recorder = loop.record();
  const browser = await chromium.launch({
    executablePath: tools.chrome,
    headless: false,
    env: loop.env,
    ignoreDefaultArgs: ['--mute-audio'],
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=600,900',
    ],
  });
  try {
    const tab = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await tab.goto(`http://127.0.0.1:${String(bridge.port)}/`);
    await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
    await tab.locator('[data-voice-mode-start]').click();
    await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible', timeout: 180_000 });
    await Bun.sleep(1_000);
    const spawnedAt = play().spawnedAt;
    const now = (): number => performance.timeOrigin + performance.now();
    await Bun.sleep(Math.max(0, spawnedAt + writeAtS * 1000 - now()));
    bridge.agentSays(REPLY.map(line => `<voice>${line}</voice>`).join('\n'));
    const nominalAt = spawnedAt + (voiceStartS + onsetMs(voice) / 1000) * 1000;
    const endAt = Math.min(nominalAt + 7_500, spawnedAt + track.length * (1000 / RATE) + 1_000);
    await Bun.sleep(Math.max(0, endAt + 300 - now()));
    const page = (await tab.evaluate(() => {
      const rig = (globalThis as unknown as { __rig: { uplink: unknown; audio: unknown } }).__rig;
      const aec = (globalThis as unknown as { __aec: { output: unknown; cuts: unknown } }).__aec;
      return { uplink: rig.uplink, audio: rig.audio, output: aec.output, cuts: aec.cuts };
    })) as PageStamps;
    await tab
      .locator('[data-voice-mode-start]')
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    const edges = page.output as readonly { kind: 'suspend' | 'resume'; at: number }[];
    const firstSuspend = edges.find(edge => edge.kind === 'suspend' && edge.at >= nominalAt - 300);
    const resumedAt =
      firstSuspend === undefined
        ? undefined
        : edges.find(edge => edge.kind === 'resume' && edge.at > firstSuspend.at)?.at;
    const recording = await recorder.stop();
    const state = bridge.state();
    const score = scoreRun({
      page,
      sent: state.sent,
      monitor: {
        startAt: recording.startedAt,
        windows: windowRms(recording.samples, recording.rate, MONITOR_WINDOW_MS),
      },
      person: { nominalAt },
      endAt,
    });
    options.log(
      `${options.kind.id} run ${String(options.run)} (lock ${options.lock}): pause ${score.pauseMs === undefined ? 'none' : `${String(Math.round(score.pauseMs))} ms`}, cut ${score.stopMs === undefined ? 'none' : `${String(Math.round(score.stopMs))} ms`}, false pauses ${String(score.falsePauses)}, false cuts ${String(score.falseStops)}, echo turns ${String(score.falseSends)}`,
    );
    return {
      cell: options.kind.id,
      run: options.run,
      score,
      cut: score.stopMs !== undefined,
      paused: score.pauseMs !== undefined,
      resumed: resumedAt !== undefined,
      resumedMs: resumedAt === undefined ? undefined : Math.round(resumedAt - nominalAt),
      stopTimes: (() => {
        const turn = state.tracker
          .result()
          .filter(each => each.wordLog?.some(w => /\bstop\b/i.test(w.text)))
          .at(0);
        const log = turn?.wordLog ?? [];
        const live = log.find(w => /\bstop\b/i.test(w.text));
        const last = log.at(-1);
        const cutAt = score.stopMs === undefined ? undefined : nominalAt + score.stopMs;
        const rel = (t: number | undefined): number | undefined =>
          t === undefined ? undefined : Math.round(t - nominalAt);
        const outcomeAt = turn?.outcomeAt;
        let cutOn: 'live' | 'final' | 'unknown' | undefined;
        if (cutAt !== undefined) {
          if (outcomeAt !== undefined && cutAt >= outcomeAt - 30) cutOn = 'final';
          else if (live !== undefined && cutAt <= live.at + 400) cutOn = 'live';
          else cutOn = 'unknown';
        }
        return {
          liveStopMs: rel(live?.at),
          lastWordsMs: rel(last?.at),
          outcomeMs: rel(outcomeAt),
          cutMs: score.stopMs === undefined ? undefined : Math.round(score.stopMs),
          cutOn,
          wordLog: log.map(w => `${String(Math.round(w.at - nominalAt))}:${w.text}`),
        };
      })(),
      turns: state.tracker
        .result()
        .filter(turn => (turn.outcomeAt ?? turn.wordsAt ?? 0) >= nominalAt - 1_500)
        .map(turn => ({
          turn: turn.turn,
          wordsAfterOnsetMs: turn.wordsAt === undefined ? undefined : Math.round(turn.wordsAt - nominalAt),
          words: turn.words,
          verdicts: turn.verdicts ?? [],
          outcome: turn.outcome,
          code: turn.code,
          outcomeAfterOnsetMs: turn.outcomeAt === undefined ? undefined : Math.round(turn.outcomeAt - nominalAt),
        })),
    };
  } finally {
    await recorder.stop().catch(() => undefined);
    await browser.close();
  }
}

import type { Clock } from '@ferretry/kernel/contract';
import { UNIT_SAMPLES, hasStopWord, wordsOf } from '../../../contract/index.ts';
import type { CaptureClock } from './capture.ts';
import type { ReplyOut } from './reply-out.ts';
import { SECOND } from './samples.ts';

/**
 * THE KEYWORD SPOTTER OF A PLAYING REPLY: while the reply plays, a small streaming model (the machine's keyword engine, in the
 * voice host: `../engine/keyword-engine.ts`) hears every uplink sample for "stop", "wait", "hold on", "pause", "cancel" and "no",
 * independent of the turn machine, so a word the speech detector never opened a turn for still cuts the reply. The spotter only
 * PROPOSES words: the page still decides whether they cut (its echo-word rule runs on them like on any words), and with no spotter
 * (the setting off, the model not installed, the host down) the stream runs today's path alone.
 *
 * THE HIT RULE. A hit inside an open or finishing turn becomes that turn's words at once and its final words (the recogniser
 * heard a stop word late or not at all). A hit with NO turn open is a bare-stop turn of its own, and that is the path the reply's own
 * echo can fool (the spotter heard "Stop." in the echo of a reply that says no stop word), so it also needs the person's voice to
 * have been LOUD where the keyword began ({@link NEAR_RMS}: the phone's canceller leaves the reply's echo far quieter than a voice).
 * A no-turn hit is also dropped when the reply's own audio said the word within the echo window (3454's rule, here as well as on the page,
 * whose word clock still judges every hit that reaches it).
 */

/** A keyword the spotter ended on: its label and how long before the end of the audio just heard it began. */
export interface KeywordHit {
  readonly keyword: string;
  readonly agoS: number;
}

/** One stream's audio on the spotter: a call answers when its audio has been heard, in the order the calls were made. */
export interface KeywordPort {
  /** Hears the next stretch (16 kHz mono); answers the keyword it ended on, if any. Never rejects: a spotter that is gone hears nothing. */
  feed(samples: Float32Array): Promise<KeywordHit | undefined>;
  /** The reply is over: the next one starts from fresh audio. */
  reset(): Promise<void>;
  /** The stream is over. */
  close(): void;
}

/** Keyword lines (BPE pieces of the model's vocabulary, fewest pieces), each with the label it fires under and the words the page is given. */
const KEYWORDS: readonly (readonly [pieces: string, label: string, words: string])[] = [
  ['▁ST O P', 'STOP', 'Stop.'],
  ['▁WA IT', 'WAIT', 'Wait.'],
  ['▁HO L D ▁ON', 'HOLD_ON', 'Hold on.'],
  ['▁PA U SE', 'PAUSE', 'Pause.'],
  ['▁CAN C EL', 'CANCEL', 'Cancel.'],
  ['▁NO', 'NO', 'No.'],
];

/** The lines a stream is given: `<pieces> @<label>`, one per line. */
export const KEYWORD_LINES = `${KEYWORDS.map(([pieces, label]) => `${pieces} @${label}`).join('\n')}\n`;

/** The spotter listens this long after the reply's last sound (its tail is still in the room), and not at all before it plays. */
const TAIL_MS = 1000;
/** After a hit the spotter is quiet this long, so one word is one cut (the page's own cut hush follows it). */
const QUIET_MS = 3000;
/** How much of the recent uplink's loudness is kept (units): the keyword began a moment before its hit. */
const LEVELS_KEPT = Math.ceil((5 * SECOND) / UNIT_SAMPLES);
/** The least RMS (of full scale) a unit near the keyword's onset has when a PERSON said it; the reply's echo after the canceller is quieter. */
const NEAR_RMS = 0.05;
/** The loudness is read from this long before the keyword began (units) to its end. */
const NEAR_LEAD_UNITS = 2;

type Phase = 'loading' | 'idle' | 'hearing' | 'working';

/** What the spotter needs from the stream that owns it. */
export interface KeywordHost {
  readonly clock: Pick<Clock, 'nowMs'>;
  readonly capture: CaptureClock;
  readonly replyOut: Pick<ReplyOut, 'playingAt' | 'echoWords'>;
  readonly streamId: string;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
  readonly ended: () => boolean;
  readonly phase: () => Phase;
  readonly turn: () => number;
  /**
   * The words of a keyword the spotter heard, whose speech began in uplink unit `onsetUnit`: with a turn open or finishing they are its
   * words now; with none open they are a turn of their own (a bare stop).
   */
  readonly keyword: (words: string, onsetUnit: number) => void;
}

const rms = (samples: Int16Array): number => {
  let sum = 0;
  for (const value of samples) sum += (value / 32768) ** 2;
  return Math.sqrt(sum / Math.max(1, samples.length));
};

export class ReplyKeywords {
  /** The loudness of each unit fed (newest last), with the unit's index on the capture clock. */
  private readonly levels: { readonly unit: number; readonly level: number }[] = [];
  private fed = false;
  private quietUntil = 0;
  private hit: { readonly turn: number; readonly words: string } | undefined;

  constructor(
    private readonly port: KeywordPort,
    private readonly host: KeywordHost,
  ) {}

  /** One uplink unit (its sound, and its index on the capture clock) reached the buffer: hears it while the reply plays. */
  onUnit(samples: Int16Array, unit: number): void {
    const { host } = this;
    if (host.ended()) return;
    const at = host.capture.at(unit);
    const live = at !== undefined && (host.replyOut.playingAt(at) || host.replyOut.playingAt(at - TAIL_MS));
    if (!live) {
      if (this.fed) void this.port.reset();
      this.fed = false;
      this.levels.length = 0;
      return;
    }
    if (host.clock.nowMs() < this.quietUntil) return;
    this.fed = true;
    this.levels.push({ unit, level: rms(samples) });
    if (this.levels.length > LEVELS_KEPT) this.levels.shift();
    void this.port.feed(Float32Array.from(samples, value => value / 32768)).then(hit => {
      if (hit !== undefined) this.heard(hit, unit);
    });
  }

  /** The recogniser's words, unless the spotter heard a keyword in this turn that they do not have. */
  withKeyword(text: string): string {
    const hit = this.hit;
    return hit === undefined || hit.turn !== this.host.turn() || hasStopWord(text) ? text : hit.words;
  }

  close(): void {
    this.port.close();
  }

  private heard(hit: KeywordHit, unit: number): void {
    const { host } = this;
    const found = KEYWORDS.find(([, label]) => label === hit.keyword.replace(/ /gu, '_'));
    if (host.ended() || found === undefined) return;
    const words = found[2];
    // The keyword began `agoS` before the end of unit `unit` (which ends at unit + 1).
    const onsetUnit = unit + 1 - (hit.agoS * 16_000) / UNIT_SAMPLES;
    const onsetMs = host.capture.at(onsetUnit);
    const phase = host.phase();
    const quiet = this.near(onsetUnit);
    const echo = this.isEcho(found[2], onsetMs);
    host.log.info('voice.stream.kws', {
      stream: host.streamId,
      turn: host.turn(),
      phase,
      keyword: found[1],
      level: Math.round(quiet.level * 1000) / 1000,
      echo,
    });
    // A turn finishing ('working') takes the keyword too: its final words are read through withKeyword after the decode.
    if (phase === 'hearing' || phase === 'working') {
      this.quietUntil = host.clock.nowMs() + QUIET_MS;
      this.hit = { turn: host.turn(), words };
      host.keyword(words, onsetUnit);
      return;
    }
    // No turn open: only a loud voice that is not the reply's own word is a stop. (In a turn the page's word clock judges the words.)
    if (phase !== 'idle' || !quiet.loud || echo) return;
    this.quietUntil = host.clock.nowMs() + QUIET_MS;
    host.keyword(words, onsetUnit);
  }

  /** The loudest unit from just before the keyword began to its end, and whether it is a voice rather than a reply's echo. */
  private near(onsetUnit: number): { readonly level: number; readonly loud: boolean } {
    const level = this.levels.reduce(
      (peak, entry) => (entry.unit >= onsetUnit - NEAR_LEAD_UNITS ? Math.max(peak, entry.level) : peak),
      0,
    );
    return { level, loud: level >= NEAR_RMS };
  }

  /** Whether the reply's own audio said these words within the echo window: then the spotter heard the reply, not the person. */
  private isEcho(words: string, onsetMs: number | undefined): boolean {
    const said = new Set(this.host.replyOut.echoWords(onsetMs));
    const heard = wordsOf(words);
    return heard.length > 0 && heard.every(word => said.has(word));
  }
}

/** Opens a stream's spotter, or `undefined` when there is none (the setting is off, no model, no native library, the host down). Never rejects. */
export async function openKeywords(
  open: (() => Promise<KeywordPort | undefined>) | undefined,
  host: KeywordHost,
): Promise<ReplyKeywords | undefined> {
  const port = await open?.().catch(() => undefined);
  if (port === undefined || host.ended()) return void port?.close();
  return new ReplyKeywords(port, host);
}

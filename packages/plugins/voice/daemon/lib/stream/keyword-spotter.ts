import type { Clock } from '@ferretry/kernel/contract';
import { UNIT_SAMPLES, hasStopWord, isBackchannel, isStopWordOnly, wordsOf } from '../../../contract/index.ts';
import type { CaptureClock } from './capture.ts';
import { FINAL_BASE_MS } from './decode-within.ts';
import { isFragment } from './echo-memory.ts';
import type { ReplyOut } from './reply-out.ts';
import { SECOND } from './samples.ts';

/**
 * THE KEYWORD SPOTTER OF A PLAYING REPLY: while the reply plays, a small streaming model (the machine's keyword engine, in the
 * voice host: `../engine/keyword-engine.ts`) hears every uplink sample for "stop", "hold on", "pause", "cancel" and "no" ("wait" is left to the engine: its hit came too unevenly to place),
 * independent of the turn machine, so a word the speech detector never opened a turn for still cuts the reply. The spotter only
 * PROPOSES words: the page still decides whether they cut (its echo-word rule runs on them like on any words), and with no spotter
 * (the setting off, the model not installed, the host down) the stream runs today's path alone.
 *
 * THE HIT RULE. Every hit must be a LOUD voice where the keyword began ({@link NEAR_RMS}: the phone's canceller leaves the reply's echo far
 * quieter than a voice, read from the keyword's own units and no later ones) and not a word the reply's own audio said within the echo window
 * (3454's rule, here as well as on the page, whose word clock still judges every hit that reaches it). A hit that passes becomes the words of
 * the open or finishing turn it lies inside (a turn that began over the reply, the keyword inside its own audio) ONLY when the recogniser
 * wrote no message there (nothing, punctuation, a backchannel, a lone stop word or a fragment): a person's sentence is never replaced
 * ({@link ReplyKeywords.withKeyword}). A keyword is only ever a STOP or a CUT, never a message the ferret receives: the FINAL words of
 * a turn take only a stop-class keyword (stop, wait, hold on, pause, cancel: the bare stop base already drops), and a "no" the
 * recogniser did not write is nothing sent. With NO turn open a stop-class hit is a bare-stop turn of its own, unless the speaker lock is
 * locked (a voice that is not yet judged cuts nothing) or the keyword lies in the audio of a turn that already ended (it answered late).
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

/**
 * How long a hit waits for its own speaker windows (ms). It covers the worst window delay under load: the final decode's base deadline
 * ({@link FINAL_BASE_MS}, 20 s; a late turn is waited for) doubled. Only age drops a hit that is still waiting, never how many others followed it.
 */
const HIT_MAX_AGE_MS = 2 * FINAL_BASE_MS;
/** A memory guard only (a television's hits never reach it in practice): past it the NEWEST unvouched hit goes, never the oldest. */
const HITS_GUARD = 32;

/** What the spotter needs from the stream that owns it. */
export interface KeywordHost {
  readonly clock: Pick<Clock, 'nowMs'>;
  readonly capture: CaptureClock;
  readonly replyOut: Pick<ReplyOut, 'playingAt' | 'echoWords' | 'spotted'>;
  readonly streamId: string;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
  readonly ended: () => boolean;
  readonly phase: () => Phase;
  readonly turn: () => number;
  /** The uplink unit the open or finishing turn's speech began in; `undefined` when the turn did not begin over the reply (no keyword is its). */
  readonly began: () => number | undefined;
  /** Whether the speaker lock is locked on the caller: a voice nobody has judged yet is not allowed to cut on its own. */
  readonly speakerLocked: () => boolean;
  /** Whether a window of the caller covers the audio of a stop heard from uplink unit `onsetUnit` to `endUnit` (exclusive): only then may it cut. */
  readonly vouches: (onsetUnit: number, endUnit: number) => boolean;
  /**
   * While a turn is open ('hearing'): the uplink unit (fractional, as the stream places a sample) of the last sample of the audio that belongs
   * to it now: its last speech plus the margin the recogniser is given. A keyword that began after it is not the turn's. `undefined` when
   * nothing places it (then no keyword is the turn's).
   */
  readonly speechEnd: () => number | undefined;
  /**
   * The words of a keyword the spotter heard, whose speech began in uplink unit `onsetUnit`: with a turn open or finishing they are its
   * words now; with none open they are a turn of their own (a bare stop).
   */
  readonly keyword: (words: string, onsetUnit: number) => void;
}

interface Hit {
  readonly turn: number;
  readonly words: string;
  readonly onsetUnit: number;
  readonly endUnit: number;
  /** When the hit was heard (the host's clock, ms): it ages out of the list. */
  readonly at: number;
  /** A locked stream shows a hit's words only once a window of the caller covers it. */
  vouched: boolean;
}

/** Whether the recogniser's words are a message (not nothing, a backchannel, a lone stop word or a fragment): then they are the person's own. */
const carriesMessage = (text: string): boolean =>
  /[\p{L}\p{N}]/u.test(text) && !isBackchannel(text) && !isStopWordOnly(text) && !isFragment(text);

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
  /** Where the newest turn's audio ended (EXCLUSIVE, an uplink unit, as the session cut it): a keyword that began there or later is not that turn's. */
  private end: { readonly turn: number; readonly unit: number } | undefined;
  /** The current turn's hits, oldest first: EVERY one stays until its own windows judge it (a later voice's hit never replaces an earlier one). */
  private hits: Hit[] = [];
  /** The hit the final words were taken from (a stop the recogniser wrote nothing for), whose window must vouch for it. */
  private used: Hit | undefined;

  constructor(
    private readonly port: KeywordPort,
    private readonly host: KeywordHost,
  ) {}

  /** One uplink unit (its sound, and its index on the capture clock) reached the buffer: hears it while the reply plays. */
  onUnit(samples: Int16Array, unit: number): void {
    const { host } = this;
    if (host.ended()) return;
    this.vouch();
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

  /** The session cut turn `turn`'s audio at `unit` (the unit its last sample was captured in): the turn's own audio ends after it. */
  turnEnded(turn: number, unit: number | undefined): void {
    this.end = { turn, unit: unit === undefined ? Number.NEGATIVE_INFINITY : Math.floor(unit) + 1 };
    // A hit recorded while the turn was open (bounded by its speech then) is dropped when it now lies past the audio the turn ended with.
    const { unit: end } = this.end;
    this.hits = this.hits.filter(hit => hit.turn !== turn || hit.onsetUnit < end);
  }

  /**
   * The recogniser's words, unless they carry no message and the spotter heard a keyword in this turn: never a person's own words.
   * `final`: a turn's FINAL words (what is sent) take only a stop-class keyword, which settles as the bare stop it is; a "no" the
   * recogniser never wrote is no message, so it stays nothing (only the interim words the page cuts on may show it).
   */
  withKeyword(text: string, final = false): string {
    // While locked a hit is words (live or final) only once a window of the caller covers it: the newest hit that one covers.
    const hit = this.hits.findLast(
      item =>
        item.turn === this.host.turn() &&
        (item.vouched || (final && this.host.vouches(item.onsetUnit, item.endUnit))) &&
        !(final && !isStopWordOnly(item.words)),
    );
    return hit === undefined || hasStopWord(text) || carriesMessage(text) ? text : this.take(hit, final);
  }

  /** The hit's words are the turn's; a final read records it, so the gate can ask a window to vouch for it. */
  private take(hit: Hit, final: boolean): string {
    if (final) {
      this.used = hit;
      if (!hit.vouched) {
        hit.vouched = true; // a window of the caller covered it at the final read
        this.quietUntil = this.host.clock.nowMs() + QUIET_MS;
      }
    }
    return hit.words;
  }

  /** The hit the final words of `turn` were taken from: where the stop was said (uplink units), or `undefined` when none was. */
  usedFor(turn: number): { readonly onsetUnit: number; readonly endUnit: number } | undefined {
    return this.used?.turn === turn ? this.used : undefined;
  }

  /** A hit kept while locked is shown once a window of the caller covers it. */
  private vouch(): void {
    const now = this.host.clock.nowMs();
    this.hits = this.hits.filter(hit => hit.vouched || now - hit.at <= HIT_MAX_AGE_MS); // a pending hit no window judged in time is let go
    if (this.host.phase() !== 'hearing') return;
    const covered = this.hits.filter(
      hit => !hit.vouched && hit.turn === this.host.turn() && this.host.vouches(hit.onsetUnit, hit.endUnit),
    );
    for (const hit of covered) hit.vouched = true;
    const newest = covered.at(-1); // one word is one cut: the hits covered together are accepted once
    if (newest !== undefined) this.accept(newest.words, newest.onsetUnit);
  }

  /** A hit that is accepted (the page may see its words) starts the quiet window, so one word is one cut. */
  private accept(words: string, onsetUnit: number): void {
    this.quietUntil = this.host.clock.nowMs() + QUIET_MS;
    this.host.keyword(words, onsetUnit);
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
    const quiet = this.near(onsetUnit, unit);
    const echo = this.isEcho(found[2], onsetMs);
    host.log.info('voice.stream.kws', {
      stream: host.streamId,
      turn: host.turn(),
      phase,
      keyword: found[1],
      level: Math.round(quiet.level * 1000) / 1000,
      echo,
    });
    // Only a loud voice that is not the reply's own word is a stop, in a turn or out of one.
    if (!quiet.loud || echo) return;
    // A turn finishing ('working') takes the keyword too: its final words are read through withKeyword after the decode.
    if (phase === 'hearing' || phase === 'working') {
      // Locked, only a stop-class hit is kept (a "no" is ignored and starts no quiet window), and it is shown as live words only once a
      // window of the caller covers it (the page cuts on words before the gate has judged the voice).
      const locked = host.speakerLocked();
      if ((locked && !isStopWordOnly(words)) || !this.inTurn(onsetUnit, unit)) return;
      // Only an accepted hit starts the quiet window: a voice no window of the caller covers must not mute the owner's own stop after it.
      const now = host.clock.nowMs();
      this.hits = this.guarded([
        ...this.hits.filter(item => item.turn === host.turn() && now - item.at <= HIT_MAX_AGE_MS),
        { turn: host.turn(), words, onsetUnit, endUnit: unit + 1, at: now, vouched: !locked },
      ]);
      if (locked) this.vouch();
      else this.accept(words, onsetUnit);
      return;
    }
    // With none open only a stop-class word is a turn of its own ("no" is an answer, never a cut by itself), never while the speaker
    // lock is locked (base lets a voice cut only after the gate's verdict), and never from the audio of a turn that already ended.
    if (phase !== 'idle' || !isStopWordOnly(words) || host.speakerLocked()) return;
    if (this.end !== undefined && onsetUnit < this.end.unit) return;
    this.quietUntil = host.clock.nowMs() + QUIET_MS;
    host.replyOut.spotted(onsetMs);
    host.keyword(words, onsetUnit);
  }

  /** Keeps the list within the memory guard: the newest unvouched hit goes first (an older one may still be the owner's), else the oldest. */
  private guarded(hits: Hit[]): Hit[] {
    const kept = [...hits];
    while (kept.length > HITS_GUARD)
      kept.splice(
        Math.max(
          0,
          kept.findLastIndex(hit => !hit.vouched),
        ),
        1,
      );
    return kept;
  }

  /**
   * Whether the keyword (it began in `onsetUnit` and ended in unit `endUnit`) overlaps the open or finishing turn's own audio, which
   * began over the reply: it ended in or after the unit the turn began in, began no more than a lead before it and before the turn's end.
   */
  private inTurn(onsetUnit: number, endUnit: number): boolean {
    const began = this.host.began();
    // The turn's end once it ended; while it is open, its speech so far plus the margin the recogniser gets.
    const open = this.host.speechEnd();
    const end =
      this.end?.turn === this.host.turn() ? this.end.unit : open === undefined ? undefined : Math.floor(open) + 1;
    return (
      began !== undefined &&
      end !== undefined &&
      endUnit >= began &&
      onsetUnit >= began - NEAR_LEAD_UNITS &&
      onsetUnit < end
    );
  }

  /** The loudest unit from just before the keyword began to the unit it ended in (never later audio), and whether it is a voice rather than a reply's echo. */
  private near(onsetUnit: number, endUnit: number): { readonly level: number; readonly loud: boolean } {
    const level = this.levels.reduce(
      (peak, entry) =>
        entry.unit >= onsetUnit - NEAR_LEAD_UNITS && entry.unit <= endUnit ? Math.max(peak, entry.level) : peak,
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

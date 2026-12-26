import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type HeardWord,
  hasStopWord,
  isStopWordOnly,
  type StreamStart,
  type TurnDecode,
} from '../../../contract/index.ts';
import { STREAM_SAMPLE_RATE } from '../../../contract/stream.ts';
import {
  type ClaimOutcome,
  SPEAKER_ASK_SENTENCE,
  SPEAKER_CLAIM_CODES,
  SPEAKER_DROP_CODES,
  SPEAKER_RELEARN_SENTENCE,
  type SpeakerDropCode,
  type SpeakerEmbedder,
  type SpeakerFrame,
  type SpeakerLockState,
  type SpeakerSnapshot,
  type SpeakerVerdict,
} from '../../../contract/speaker.ts';
import { type Claim, DroppedTurns, type DroppedWindow } from '../speaker/dropped.ts';
import { HeldShort, SHORT_HOLD } from '../speaker/held-short.ts';
import type { PrintKeep } from '../speaker/keep.ts';
import { SpeakerLock } from '../speaker/lock.ts';
import { thrownVoice } from '../speaker/thrown-voice.ts';
import { callerEndMs, DISOWNED, disowned, readTurn, type ScoredWindow, type TurnReading } from '../speaker/reading.ts';
import { type StopSpan, stopCount, stopSpansOf, tiedToCaller } from '../speaker/stop-spans.ts';
import { callerStretch, TurnAudio } from '../speaker/stretch.ts';
import { EMBED_REST_BUDGET_MS, SPEAKER_THRESHOLDS } from '../speaker/thresholds.ts';
import { ClaimLog } from '../speaker/claim-log.ts';
import { EmbedLane } from '../speaker/embed-lane.ts';
import { WindowEmbedder, type EmbeddedWindow } from '../speaker/window-embedder.ts';
import { LEAD_IN, SECOND } from './samples.ts';
import { LevelGate, loudestMoment } from './level-gate.ts';
import { StopSeen } from './stop-seen.ts';
import { TapCut } from './tap-cut.ts';
import { bareStopFields, stopInOtherTurn, stopIsCallers } from './stop-verdict.ts';
import { SpotStops } from './spotter-proof.ts';

/**
 * THE SPEAKER LOCK OF ONE STREAM (owner order 2026-12-15), for `session.ts`: the lock, the embed queue and the open turn's windows;
 * it answers whose words and whose turn it is. Chat streams only (off/unavailable: no-ops, every turn heard). Logs no word or vector.
 */

type Mode = 'inactive' | 'off' | 'active' | 'unavailable';

/** The stream keeps about 0.3 s of audio on each side of the voice: what its turns hold beyond the speech itself. */
const MARGIN_SECONDS = 0.6;

/** An embedder that fails this many turns in a row is given up on for the rest of the call (the page then says so once). */
const FAILURES_MAX = 3;

/** Speech that starts this soon (samples) in the buffer a cut turn left, within this long (ms), carries on that turn's utterance. */
const CONTIGUOUS = Math.round(0.25 * SECOND);
const CONTINUES_MS = 1_500;

/** What the gate takes from the stream's own parts (so `session.ts` hands them over whole). */
export interface SpeakerGateParts {
  /** `undefined` when this machine has no speaker embedder: the lock is `unavailable`. */
  readonly speaker?: SpeakerEmbedder;
  readonly prints?: PrintKeep; // the print kept across one voice-mode session's reopens (absent: never kept)
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  readonly streamId: string;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
}

export class SpeakerGate {
  private mode: Mode = 'inactive';
  private lock: SpeakerLock | undefined;
  private session: string | undefined; // this stream's voice-mode session: its print is kept for the next stream
  /** The page sent `speaker` in its start record, so it reads the snapshot key; an older page gets none. */
  private reports = false;
  private speaks = false;
  private readonly lane = new EmbedLane(() => (this.mode === 'active' ? this.parts.speaker : undefined));
  private current: WindowEmbedder | undefined;
  private verdict: { readonly turn: number; readonly verdict: SpeakerVerdict } | undefined;
  /** The open turn: its number, whether it began while the reply was playing, its scored windows and its audio's length. */
  private turn = 0;
  /** Counts every turn opened: a slow `embedRest` of an earlier turn must not write into the turn that replaced it. */
  private opened = 0;
  private overReply = false;
  /** The turn began inside the reply's sound or within the echo tail after it (the reply may have been hushed an instant before). */
  private nearReply = false;
  /** Whether a moment `offsetMs` from the turn's onset is inside the reply's sound or its echo tail (`undefined`: the onset could not be placed). */
  private near: (offsetMs: number) => boolean | undefined = () => undefined;
  /** How far before the onset the turn's audio begins (ms): a window's own time is the onset plus its start minus this. */
  private leadMs = 0;
  /** When the last turn ended because of another voice (see `dropPoint`); the next turn may carry on its utterance. */
  private cutAt: number | undefined;
  /** The open turn carries on an utterance the stream cut short. */
  private continues = false;
  /** The last `limit` pulled the end of the speech back: another voice is why the turn is ending. */
  private pulledBack = false;
  private windows: ScoredWindow[] = [];
  /** "It's me" ends the open turn where the tap landed. */
  private readonly tap = new TapCut();
  /** The open turn's embedded windows: what "That was me" teaches the voiceprint, if the lock drops the turn. */
  private embeds: DroppedWindow[] = [];
  /** The last few turns the lock dropped, for "That was me": in memory only, gone with the stream. */
  private readonly dropped = new DroppedTurns();
  /** A short turn the lock could not judge that scores as the caller's: held for the next turn, judged with it (V2). */
  private readonly short = new HeldShort();
  /** How the person's claims ended: the newest few, each shown in the snapshots for a while. */
  private readonly claims = new ClaimLog(() => this.parts.clock.nowMs());
  /** Sound far softer than the person's own turns (`level-gate.ts`): what this call has sent, and the turn the live check calls too quiet. */
  private readonly level = new LevelGate();
  private quietTurn: number | undefined;
  /** The turn before this one was held as too quiet: this one is never held (never two in a row: a person who is not heard says it again). */
  private lastHeld = false;
  /** The loudest moment of the open turn at the last look (every tick while it is heard): what the turn's end is judged by, since a turn another voice ended early is cut short. */
  private turnLevel = 0;
  private audioMs = 0;
  /** The audio handed to the engine so far (ms): the clock the engine's words and the windows share. */
  private fedMs = 0;
  /** Where the open turn's stop words were said, how many its last text held, and how much audio the engine had heard then. */
  private stops: StopSpan[] = [];
  private stopsHeard = 0;
  private heardAtMs = 0;
  /** The stop words of the turn that is ending, by the engine's own word times (none when it gave none: WebAssembly, Google). */
  private timedStops: readonly StopSpan[] = [];
  /** Every stop only the spotter heard, placed in the open turn's audio: a window of the caller must cover one to vouch, and hold one whole to stop the work. */
  private readonly spots = new SpotStops();
  /** The caller's vouched stop word inside another voice's open turn, seen in `tie`: the work stops then (once), kept turn or not. */
  private readonly seen = new StopSeen();
  /** What `mine` made of the turn that is ending, for `judge`. Absent when the embedder failed on it. */
  private reading: TurnReading | undefined;
  /** The open turn's audio (stage 2 cuts the caller's stretch from it), and that stretch once `embedRest` has made it. */
  private readonly audio = new TurnAudio();
  private stretch: { readonly seconds: number; readonly embedding?: Float32Array } | undefined;
  private failures = 0;
  private embedMs = 0;

  constructor(
    private readonly parts: SpeakerGateParts,
    /** Says a line in the machine's reply voice; only called when the stream asked for it. */
    private readonly say: (text: string) => void,
    private readonly stopped: (turn: number) => void,
  ) {}

  /** Locked on the caller (another voice is judged before it may cut or send), or learning AGAIN after "It's me": the spotter has no audio to score then. */
  get locked(): boolean {
    return this.mode === 'active' && (this.lock?.state === 'locked' || this.lock?.relearning === true);
  }

  /** The open turn's bare stop is VOUCHED: the lock is `locked` (the page then leaves the WORK stop to the machine) and a window reads at `bareStopScore` (or the stop was `spotted`). Read before `judge`. */
  vouchesStop(spotted = false): boolean {
    if (this.mode !== 'active' || !this.reports || this.lock?.state !== 'locked') return false;
    return spotted || this.windows.some(w => w.score >= SPEAKER_THRESHOLDS.bareStopScore);
  }

  /** The start record decides whether the lock runs: chat streams only, and only unless the person turned it off. */
  begin(start: StreamStart): void {
    if (start.purpose !== 'chat') return;
    this.reports = start.speaker !== undefined;
    this.speaks = start.reply === 'machine';
    if (start.speaker === 'off') this.mode = 'off';
    else if (this.parts.speaker === undefined) this.giveUp('no_embedder');
    else {
      this.mode = 'active';
      this.session = start.session;
      this.lock = this.parts.prints?.take(start.session) ?? new SpeakerLock();
    }
  }

  /** Loads the model now (the stream is about to listen), so the first turn does not pay for it. */
  probe(): void {
    const embedder = this.parts.speaker;
    if (this.mode !== 'active' || embedder === undefined) return;
    this.lane.load(
      embedder.available().then(
        available => {
          // A fixed code, never the probe's sentence: that can carry a native error's text.
          if (!available.ok) this.giveUp('not_available');
        },
        () => this.giveUp('probe_failed'),
      ),
    );
  }

  /**
   * Whether the level gate runs: chat streams whose page asked for the `speaker` key (it draws the chip and sends "That was me").
   * It runs with the lock on or off and judges no voice.
   */
  get gating(): boolean {
    return this.reports;
  }

  /**
   * The open turn so far, `audio` its sound from the onset: while its loudest half second is far under the person's own turns the snapshot
   * calls it another voice's, so it makes no pause and its words stop nothing (the page's lock rules, `barge-speaker.ts`). The moment it is
   * louder the snapshot goes back to saying nothing of it, and it is an ordinary turn with all its words from the start.
   */
  liveQuiet(turn: number, audio: Float32Array, overReply: boolean, stopWord: boolean): void {
    if (!this.reports) return;
    this.turnLevel = loudestMoment(audio);
    this.quietTurn = this.holds(overReply, stopWord, this.turnLevel) ? turn : undefined;
  }

  /**
   * Whether a turn this loud is held back: only one that began over the answer (in silence the person is always heard: they may have moved
   * away from the phone), not right after a held one, never one that says a stop word, and only when far softer than the person's own.
   */
  private holds(overReply: boolean, stopWord: boolean, level: number): boolean {
    return overReply && !stopWord && !this.lastHeld && this.level.quiet(level);
  }

  /**
   * The turn has ended with words that would be sent. True when it is far softer than the person's own turns of this call: then it is
   * NOT sent and its words are kept for "That was me". Otherwise it counts as one of the person's. Logs the difference in dB, never a word.
   */
  tooQuiet(turn: number, words: string, overReply: boolean): boolean {
    if (!this.reports) return false;
    const level = this.turnLevel;
    if (!this.holds(overReply, hasStopWord(words), level)) {
      this.quietTurn = undefined;
      this.lastHeld = false;
      this.level.pass(level);
      return false;
    }
    this.lastHeld = true;
    this.quietTurn = turn;
    this.level.keep(turn, level);
    this.dropped.keep(turn, words, []);
    const softer = this.level.softerBy(level);
    this.parts.log.info('voice.stream.level_gate', {
      stream: this.parts.streamId,
      turn,
      softerDb: softer === undefined ? 0 : Math.round(softer),
    });
    return true;
  }

  /** A turn is open: its audio is fed here as it is heard, and cut into windows. */
  openTurn(
    turn: number,
    overReply: boolean,
    speechStart: number,
    near: (offsetMs: number) => boolean | undefined = () => undefined,
  ): void {
    this.cancelTurn();
    this.turnLevel = 0;
    if (this.mode !== 'active') return;
    // Every turn starts clean: whatever became of the one before (no words, dropped over the reply, failed) leaves nothing in it.
    this.lock?.beginTurn();
    // Speech that follows a turn another voice ended with no pause is the same run, not a new turn to count.
    const now = this.parts.clock.nowMs();
    this.continues = this.cutAt !== undefined && now - this.cutAt <= CONTINUES_MS && speechStart <= CONTIGUOUS;
    this.cutAt = undefined;
    this.pulledBack = false;
    this.tap.clear();
    this.verdict = undefined;
    this.opened += 1;
    this.turn = turn;
    this.overReply = overReply;
    this.near = near;
    this.nearReply = near(0) === true;
    this.leadMs = (Math.min(speechStart, LEAD_IN) / SECOND) * 1000;
    this.windows = [];
    this.embeds = [];
    this.reading = undefined;
    this.audioMs = 0;
    this.fedMs = 0;
    this.stops = [];
    this.stopsHeard = 0;
    this.timedStops = [];
    this.spots.clear();
    this.seen.words = '';
    this.heardAtMs = 0;
    this.audio.clear();
    this.stretch = undefined;
    this.current = new WindowEmbedder(
      samples => this.lane.embed(samples),
      window => this.windowDone(turn, window),
      undefined,
      samples => this.lane.embedNow(samples),
    );
  }

  /** More of the open turn's audio (handed back, so the caller passes it on). */
  feed(samples: Float32Array): Float32Array {
    if (this.current !== undefined) this.audio.push(samples);
    this.current?.push(samples);
    this.fedMs += (samples.length / STREAM_SAMPLE_RATE) * 1000;
    return samples;
  }

  /**
   * The engine's words of the open turn changed (`decoded`: what that decode covered). A stop word is placed in time by the engine's
   * own word times, else by the audio the decode that first held it was the first to hear: the caller's window must overlap THAT (`tie`).
   */
  heard(text: string | undefined, decoded: TurnDecode | undefined): void {
    if (text === undefined || this.mode !== 'active' || this.current === undefined) return;
    this.seen.words = text;
    const found = stopCount(text);
    if (decoded?.words !== undefined) this.stops = [...stopSpansOf(decoded.words)];
    else if (found > this.stopsHeard)
      // a span of audio, not a word's time: it ties the AUDIO cut only (`tie`), never the work (`timedStops`), so it carries no text
      this.stops.push({ startMs: decoded?.fromMs ?? this.heardAtMs, endMs: decoded?.toMs ?? this.fedMs, text: '' });
    this.stopsHeard = found;
    this.heardAtMs = this.fedMs;
    this.tie();
  }

  /**
   * The verdict of a turn another voice opened moves to `me` only where the caller said a stop word: a window labelled `me` (the caller, at
   * least the bare-stop bar) that overlaps the audio of a stop word. A `me` window anywhere else (her "yeah" over a TV) moves nothing, so
   * the TV's own "no" or "wait" is never taken for hers. Never taken back inside the turn (the page cannot un-cut); the WORK is `judge`'s.
   */
  private tie(): void {
    const stops = [...this.stops, ...this.spots.all];
    if (this.verdict?.turn === this.turn && this.verdict.verdict === 'other' && tiedToCaller(this.windows, stops))
      this.verdict = { turn: this.turn, verdict: 'me' };
    const locked = this.reports && this.lock?.state === 'locked';
    if (locked && this.seen.check(this.turn, this.windows, this.stops, this.overReply, this.nearReply))
      this.stopped(this.turn);
  }

  /**
   * Where the open turn's speech ends, given the voice detector's end (`end`) and where the turn began (sample offsets). Once locked
   * (or learning again), a newest window of another voice counts as silence: speech ends at the caller's last window, so a TV cannot
   * hold a turn open and a turn of only another voice ends at once. NOT for a turn that began over the reply: the reply heard back is
   * another voice too, and ending it early would restart the engine under the owner's own "Stop." (the page cuts a tick later).
   */
  limit(end: number, turnStart: number): number {
    this.pulledBack = false;
    const tapped = this.tap.limit(end); // the tap ends the turn, over the reply or not: what follows is a new turn
    if (tapped < end) return tapped;
    if (this.current === undefined || this.overReply || this.lock?.judging !== true) return end;
    const caller = callerEndMs(this.windows);
    if (caller === undefined) return end;
    const limited = Math.min(end, turnStart + Math.round((caller / 1000) * SECOND));
    this.pulledBack = limited < end;
    return limited;
  }

  /**
   * Where the buffer is cut when the turn ends at `cut` with `pushedTo` already handed over. A turn another voice ended drops what
   * was handed over past its cut too, or that audio would be heard again as a new turn (one utterance, many turns).
   */
  dropPoint(cut: number, pushedTo: number): number {
    this.cutAt = this.pulledBack ? this.parts.clock.nowMs() : undefined;
    return this.pulledBack ? Math.max(cut, pushedTo) : cut;
  }

  /** A stop only the spotter heard, over `span` (ms from the turn's onset; `null`: unplaced): whether a window of the caller covers it. The turn's verdict ties to it too. */
  spotted(span: { readonly startMs: number; readonly endMs: number } | null): boolean {
    if (span === null || this.mode !== 'active') return false;
    this.spots.add(span, this.leadMs);
    this.tie();
    return tiedToCaller(this.windows, this.spots.latest);
  }

  /** The open turn is given up (it failed). */
  cancelTurn(): void {
    this.current?.cancel();
    this.current = undefined;
    this.audio.clear();
    this.lock?.beginTurn();
  }

  /** The stream is over: nothing more is embedded, and the voiceprint is released with the lock. */
  end(): void {
    this.cancelTurn();
    if (this.lock !== undefined) this.parts.prints?.put(this.session, this.lock);
    this.lock = undefined;
    this.short.clear();
    this.dropped.clear();
  }

  /**
   * The audio of the turn not handed over yet, then its end: the windows still to embed. Runs beside the decode. When the
   * embedder fails the turn is heard as it was before the lock existed.
   */
  async embedRest(rest: Float32Array): Promise<void> {
    const current = this.current;
    this.current = undefined;
    if (current === undefined) return;
    const began = this.parts.clock.nowMs();
    const opened = this.opened;
    this.audio.push(rest);
    // The caller's stretch of this turn (stage 2) is cut from the windows in and embedded NOW, beside the last window and the
    // decode: both start at the end of speech, so the verdict waits for one embed, not two.
    const stretch =
      this.lock?.wantsStretch === true
        ? callerStretch(this.windows, this.audio, (current.seconds + rest.length / STREAM_SAMPLE_RATE) * 1000)
        : undefined;
    // A stretch that fails to embed is not the turn failing: the windows' verdict stands and stage 2 is skipped (logged below).
    let stretchFailed = false;
    const stretchEmbed =
      stretch?.samples === undefined
        ? undefined
        : this.lane.embedNow(stretch.samples).catch(() => {
            stretchFailed = true;
            return undefined;
          });
    // The windows still to embed get a budget: a stuck embed or a model load that never ends must not hold the stream in
    // `working`. Past it the turn is given up here (a late window is ignored: `cancel`) and heard as unlocked.
    const work = Promise.all([current.finish(rest), stretchEmbed]).then(([, embedding]) => embedding);
    work.catch(() => undefined);
    let stop: (() => void) | undefined;
    const late = new Promise<never>((_, reject) => {
      stop = this.parts.clock.after(milliseconds(EMBED_REST_BUDGET_MS), () => reject(new Error('embed budget')));
    });
    try {
      const embedding = await Promise.race([work, late]);
      if (opened !== this.opened) return;
      if (stretchFailed)
        this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, code: 'stretch_embed_failed' });
      if (stretch !== undefined)
        this.stretch = { seconds: stretch.seconds, ...(embedding === undefined ? {} : { embedding }) };
      this.failures = 0;
      this.embedMs = this.parts.clock.nowMs() - began;
      this.audioMs = current.seconds * 1000;
    } catch {
      current.cancel();
      if (opened !== this.opened) return;
      this.stretch = undefined;
      // The windows already labelled are verdicts made: judge on them (a TV turn is not sent because the last embed ran late). Failing
      // open is for a turn with none.
      if (this.windows.length > 0) this.audioMs = current.seconds * 1000;
      else this.embeds = [];
      if (this.mode !== 'active') return;
      this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, code: 'embed_failed' });
      this.failures += 1;
      if (this.failures >= FAILURES_MAX) this.giveUp('embed_failed');
    } finally {
      stop?.();
    }
  }

  /**
   * The words of the turn that are the caller's, from the words the engine heard (with their times when it has them): the whole
   * text when the turn is all the caller's, or all another voice's (`judge` drops that one, and the page greys its words).
   */
  mine(heard: { readonly text: string; readonly words?: readonly HeardWord[] | undefined }): string {
    this.reading = undefined;
    this.timedStops = heard.words === undefined ? [] : [...stopSpansOf(heard.words)];
    if (this.mode !== 'active' || this.windows.length === 0) return heard.text;
    this.reading = readTurn(this.windows, this.audioMs, heard.words);
    const kept = this.reading.kept;
    return !this.reading.hasMe || this.reading.allMe || kept === undefined
      ? heard.text
      : kept.map(word => word.text).join(' ');
  }

  /**
   * The drop code of the turn that just ended (at `atMs`, with these final words) when the lock does not let it through; `undefined`
   * lets it through. `holdable`: a turn too short to tell that scores as the caller's (`bareStopScore`) is HELD ({@link SHORT_HOLD}),
   * not dropped, and judged with the next turn. A bare stop is never held; a confident other voice (under that bar) is dropped.
   */
  judge(
    atMs: number,
    words: string,
    holdable = false,
    callerStopped: () => void = () => undefined,
  ): SpeakerDropCode | typeof SHORT_HOLD | undefined {
    const lock = this.lock;
    const reading = this.reading;
    this.reading = undefined;
    if (lock === undefined || reading === undefined || this.mode !== 'active') return undefined;
    const best = this.windows.reduce((top, window) => Math.max(top, window.score), -1);
    const seconds = Math.max(0, this.audioMs / 1000 - MARGIN_SECONDS);
    const wasLocked = lock.state === 'locked';
    const thrown = thrownVoice(this.lock, this.embeds, this.windows);
    // A held short turn counts with this one when this one scores as the caller's too; a bare stop is judged alone.
    const stop = isStopWordOnly(words);
    const carried = this.short.evidence;
    const strong = best >= SPEAKER_THRESHOLDS.bareStopScore;
    const joined = carried !== undefined && strong && !stop ? carried : undefined;
    const judgement = lock.judge({
      ...(joined === undefined ? {} : { joined }),
      hasMe: reading.hasMe,
      best,
      seconds,
      atMs,
      overReply: this.overReply,
      nearReply: this.nearReply,
      words,
      continues: this.continues,
      ...(this.stretch === undefined ? {} : { stretch: this.stretch }),
    });
    this.verdict = { turn: this.turn, verdict: judgement.verdict };
    this.parts.log.info('voice.stream.speaker', {
      stream: this.parts.streamId,
      turn: this.turn,
      lock: lock.state,
      verdict: judgement.verdict,
      score: Math.round(best * 100) / 100,
      windows: this.windows.length,
      other: this.windows.filter(window => window.label === 'other').length,
      ...(this.continues ? { continued: true } : {}),
      ...(judgement.stage === undefined ? {} : { stage: Math.round(judgement.stage * 100) / 100 }),
      ms: this.embedMs,
    });
    if (judgement.asked !== undefined) {
      this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, ask: judgement.asked });
      if (this.speaks) this.say(SPEAKER_ASK_SENTENCE);
    }
    // A bare stop is never dropped for the lock's doubt alone (a lost stop lets the work run on), only when it does not score as the
    // caller (`stopIsCallers`, asked of EVERY verdict once locked); a confident other voice stays dropped, and so does the thrown voice
    // while learning again (`thrownVoice`). With no thrown print (first learning) no verdict is the caller's.
    let code = judgement.code;
    if (stop) {
      const callers = wasLocked ? stopIsCallers(judgement.verdict, best) : !thrown;
      if (callers && code === SPEAKER_DROP_CODES.unsure) code = undefined;
      else if (!callers && code === undefined) code = SPEAKER_DROP_CODES.unsure;
      this.logStop(judgement.verdict, best, code === undefined);
      if (code === undefined) return undefined;
    }
    if (code === undefined && joined !== undefined) this.short.clear(); // the held words were judged with this turn and go with it
    // The caller's stop word inside this turn (`stopInOtherTurn`) is asked BEFORE the hold: a held turn never stops the work.
    const callerStop =
      code !== undefined &&
      wasLocked &&
      stopInOtherTurn(this.windows, this.timedStops, this.overReply, this.nearReply, words);
    if (code === SPEAKER_DROP_CODES.unsure && holdable && strong && !stop && !callerStop) {
      this.short.hold(seconds, best, this.embeds);
      this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, turn: this.turn, held: 'short' });
      return SHORT_HOLD;
    }
    // A turn dropped (not held) as another voice's that holds the caller's stop word stops the ferret once.
    if (callerStop) {
      this.logStop('in_other_turn', best, true);
      callerStopped();
    }
    if (code !== undefined) {
      // A mixed turn (the person's windows, then another voice's, and the page shows only the person's words) teaches the print the
      // person's windows and the unsure ones: the other voice's are how a television would get in.
      const mixed = reading.hasMe && !reading.allMe && reading.kept !== undefined;
      this.dropped.keep(
        this.turn,
        words,
        this.embeds.filter((_, at) => !mixed || this.windows[at]?.label !== 'other'),
      );
    }
    return code;
  }

  /**
   * Nothing followed held words in time (or a bare stop came): they are dropped, visible and claimable under `turn` with `words`. Words the
   * lock holds no evidence for (only a noise, or a short turn whose evidence a later turn took along) are claimable too, and teach it nothing.
   */
  expireHold(turn: number, words: string): void {
    this.dropped.keep(turn, words, this.short.take()?.embeds ?? []);
  }

  /**
   * What the lock heard in the turn that just ended, in numbers (never a word): its state, its windows by label and the best score.
   * `onlyCaller` only while locked: true when there is at least one window and every one is the caller's.
   */
  facts(): Record<string, string | number | boolean> {
    const active = this.mode === 'active' && this.lock !== undefined;
    const count = (label: ScoredWindow['label']): number =>
      this.windows.filter(window => window.label === label).length;
    const me = count('me');
    const best = this.windows.reduce((top, window) => Math.max(top, window.score), 0);
    return {
      lock: active ? (this.lock?.state ?? 'off') : 'off',
      windows: this.windows.length,
      me,
      other: count('other'),
      unsure: count('unsure'),
      best: Math.round(best * 100) / 100,
      ...(active && this.lock?.state === 'locked'
        ? { onlyCaller: this.windows.length > 0 && me === this.windows.length }
        : {}),
    };
  }

  /**
   * The reply's own words were dropped as an echo: keep them for "That was me", unless the lock heard only another voice in the turn
   * (a television, not the person). Nothing it holds teaches the voiceprint. Whether the turn can be claimed.
   */
  keepEchoed(turn: number, words: string): boolean {
    const onlyOther =
      this.mode === 'active' && this.windows.length > 0 && this.windows.every(window => window.label === 'other');
    if (onlyOther) return false;
    this.keepUnsent(turn, words);
    return true;
  }

  /** A turn the lock let through and that is not sent all the same (a lone letter): always claimable, whatever a tap has made of its sound since. It teaches nothing. */
  keepUnsent(turn: number, words: string): void {
    this.dropped.keep(turn, words, []);
  }

  /** "That was me" for `turn` (`DroppedTurns`): nothing found and a repeat of a sent claim are answered here; only a first claim is for the caller to send. */
  claim(turn: number): Claim {
    const found = this.dropped.claim(turn);
    if (found.kind === 'expired') this.claims.add({ turn, outcome: 'dropped', code: SPEAKER_CLAIM_CODES.expired });
    else if (found.kind === 'repeat' && found.outcome !== undefined) this.claims.add(found.outcome);
    return found;
  }

  /**
   * How the send of a claimed turn ended. A sent one teaches the CURRENT voiceprint the turn's windows (capped like any adapting;
   * the lock changes in no other way); a failed one leaves the turn claimable again.
   */
  claimOutcome(outcome: ClaimOutcome): void {
    this.claims.add(outcome);
    if (outcome.outcome === 'sent') this.level.counted(outcome.turn); // a turn the person claimed is one of theirs
    if (outcome.outcome === 'sent') {
      const adapted = this.lock?.adaptFrom(this.dropped.sent(outcome.turn, outcome)) === true;
      this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, claim: 'sent', adapted });
    } else this.dropped.failed(outcome.turn);
  }

  /** A claimed turn's send did not go and said nothing (the stream was ending): it may be claimed again. */
  claimReopen(turn: number): void {
    this.dropped.failed(turn);
  }

  /** Whether a bare stop dropped over the reply is the caller's (the machine then owes the ferret that stop). Read without judging; no lock running, or not yet locked: the caller's. */
  callersStop(spot?: { readonly startMs: number; readonly endMs: number } | null): boolean {
    if (this.mode === 'active' && this.lock?.relearning === true && thrownVoice(this.lock, this.embeds, this.windows)) {
      this.logStop('relearn', -1, false);
      return false;
    }
    if (spot !== undefined && this.locked) {
      this.spotted(spot); // a spotter-only stop cuts the audio on a brush; the WORK needs ANY spotted stop of the turn held whole (`spotter-proof.ts`)
      return this.spots.stopsWork(this.windows);
    }
    if (this.mode !== 'active' || this.lock?.state !== 'locked' || this.reading === undefined) return true;
    const best = this.windows.reduce((top, window) => Math.max(top, window.score), -1);
    const callers = stopIsCallers('unsure', best);
    this.logStop('over_reply', best, callers);
    return callers;
  }

  private logStop(verdict: string, best: number, sent: boolean): void {
    this.parts.log.info('voice.stream.bare_stop', bareStopFields(this.parts.streamId, this.turn, verdict, best, sent));
  }

  /** The person's answer to the open question (a stale id changes nothing). */
  answer(frame: SpeakerFrame, buffer: { readonly length: number }): boolean {
    if (this.mode !== 'active' || this.lock === undefined) return false;
    const applied = this.lock.answer(frame.ask, frame.answer, this.parts.clock.nowMs());
    this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, answer: frame.answer, applied });
    // The voiceprint is gone: the machine says to give it a sentence (the page shows it, and speaks it when the voice is the phone's).
    const relearn = applied && frame.answer === 'me';
    if (relearn) {
      this.tap.mark(this.current !== undefined, buffer.length); // the audio that has arrived is before the tap
      this.windows = disowned(this.windows); // the open turn's windows were labelled by that print: it is judged again by what follows the tap
      if (this.verdict?.turn === this.turn) this.verdict = { turn: this.turn, verdict: 'other' };
    }
    if (relearn && this.speaks) this.say(SPEAKER_RELEARN_SENTENCE);
    return relearn; // true: learning again, so the stream drops its held short words too (`expireHold` keeps them for "That was me" and clears the evidence: they join nothing said after)
  }

  /** `snapshot` as the key of a snapshot: nothing for a stream whose page did not ask for it. */
  key(turn: number): { readonly speaker?: SpeakerSnapshot } {
    const speaker = this.snapshot(turn);
    return speaker === undefined ? {} : { speaker };
  }

  /** The `speaker` key of the snapshot for `turn`; `undefined` for a stream whose page did not ask for it. */
  snapshot(turn: number): SpeakerSnapshot | undefined {
    if (!this.reports) return undefined;
    const lock: SpeakerLockState =
      this.mode === 'off' ? 'off' : this.mode === 'unavailable' ? 'unavailable' : (this.lock?.state ?? 'learning');
    const ask = this.mode === 'active' ? this.lock?.ask : undefined;
    const claims = this.claims.live();
    // A turn far softer than the person's own is reported as another voice's (the page's lock rules then give it no pause and let its words
    // stop nothing): the one word the page already understands, so an older page needs no change.
    if (this.quietTurn === turn)
      return { lock: 'locked', verdict: 'other', ...(claims.length === 0 ? {} : { claims }) };
    return {
      lock,
      ...(this.verdict?.turn === turn ? { verdict: this.verdict.verdict } : {}),
      ...(ask === undefined ? {} : { ask }),
      ...(claims.length === 0 ? {} : { claims }),
    };
  }

  /** A window of the open turn is embedded: the lock labels it (and learns from it, or remembers another voice). */
  private windowDone(turn: number, window: EmbeddedWindow): void {
    if (this.lock === undefined || this.mode !== 'active' || turn !== this.turn) return;
    const seen = this.tap.tapped
      ? DISOWNED
      : this.lock.observe({
          embedding: window.embedding,
          seconds: window.seconds,
          atMs: this.parts.clock.nowMs(),
          levelDb: window.levelDb,
          // THIS window was heard over or near the reply: it may be the machine's own voice coming back, which must teach the lock nothing.
          overReply: this.nearTheReply(window),
        });
    this.windows.push({ startMs: window.startMs, endMs: window.endMs, score: seen.score, label: seen.label });
    this.embeds.push({ embedding: window.embedding, seconds: window.seconds });
    // The barge-in verdict: the first full window gives it (`unsure` at the lone bar); a later `other` moves to `me` only in `tie`.
    const first = this.windows.length === 1;
    const me = seen.label === 'me' || (first && seen.label === 'unsure' && seen.score >= SPEAKER_THRESHOLDS.loneScore);
    if (first) this.verdict = { turn, verdict: me ? 'me' : 'other' };
    else this.tie();
  }

  /**
   * Whether a window's own sound falls inside the reply's sound or echo tail, from its capture time (turn onset + window offset), so a
   * caller answering at once or talking over the reply is still learned from clear windows; an unplaced onset uses the turn's flag.
   */
  private nearTheReply(window: EmbeddedWindow): boolean {
    const start = this.near(window.startMs - this.leadMs);
    if (start === undefined) return this.overReply || this.nearReply;
    return start || this.near(window.endMs - this.leadMs) === true;
  }

  /** The lock cannot run here: every turn is heard as before, and the reason is logged once. */
  private giveUp(reason: string): void {
    if (this.mode === 'unavailable') return;
    this.mode = 'unavailable';
    this.lock = undefined;
    this.parts.log.info('voice.stream.speaker', { stream: this.parts.streamId, lock: 'unavailable', reason });
  }
}

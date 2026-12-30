import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  FRAMES_PER_TICK,
  SPEAK_QUEUE_MAX,
  TICK_MS,
  UNIT_SAMPLES,
  type ReplyAudio,
  type ReplyAudioPart,
  LINE_CAPTION_MAX_CHARS,
  LINE_CAPTION_WORDS_MAX,
  type LineCaption,
  type ReplySpeakerApi,
  type ReplyState,
  type ReplyWhy,
  type SpeechCut,
  ECHO_TAIL_MS,
  isStopOnly,
  isStopWordOnly,
  VoiceEngineError,
  decodeLineFrame,
} from '../../../contract/index.ts';
import { splitForSpeech } from '../reply/chunks.ts';
import { CallTally, type CallCounts } from './call-counts.ts';
import { EchoMemory, type OverReplyDrop, overReplyDrop } from './echo-memory.ts';
import { createSaid, type Said } from './said.ts';
import { SECOND } from './samples.ts';
import { toInt16 } from './units.ts';
import { wordStartsMs, wordsOf } from './word-timings.ts';

/**
 * THE REPLY VOICE OF A STREAM, moved out of the dispatcher unchanged (V-0): the lines the device sent to be spoken, the machine
 * making them one at a time, the sound waiting for its place in the downlink, and what hush and drop do to all three.
 */

/** Why one line was not spoken by the machine, so the device reads it instead. These are codes, not sentences: the browser decides what to say. */
const LINE_ABSENT = 'reply_voice_absent';
/** The same, because the voice does not fit in memory now (`room-keeper.ts`): the page says that instead of "stopped". */
const LINE_NO_ROOM = 'reply_voice_no_room';
const LINE_FAILED = 'reply_voice_failed';
const LINE_QUEUE_FULL = 'queue_full';
/** The reply voice did not finish loading in time: the lines waiting for it are handed back so the device reads them. */
const LINE_SLOW = 'reply_voice_slow';
/** This machine was measured too slow to speak without holes: the device's own voice has the whole call. */
const LINE_TOO_SLOW = 'reply_voice_too_slow';
/** How long a stream waits for the reply voice to load before it gives up on it. Cold loads measure 1.7 to 3 s; this is about 7 times that. */
const WARM_DEADLINE_MS = 20_000;
/**
 * How long a voice that is still ending is waited for before that load begins: up to 8 s to free its model and 15 s for its host to close.
 * A limit of its own, so a slow end never eats the seconds of a healthy load and leaves the whole call to the device's voice. A line that
 * waits meanwhile has its own clock: whatever the voice does, it goes to the device {@link WARM_DEADLINE_MS} after it came.
 */
const FREE_DEADLINE_MS = 25_000;
/** The lines whose first sound went down that the voice still remembers as heard; the machine holds fewer than this waiting. */
const BEGAN_MAX = 64;

/** The most sound waiting to be sent down: more than this and the next line is not made until some has gone. */
const OUTGOING_MAX = 30 * SECOND;

/**
 * Sound made for one line, waiting for its place in the downlink, already Opus: one packet per 40 ms frame. `samples` is how much
 * of it is sound (only a line's last piece ends in a part frame, zero padded). An empty one is a line's end or its failure.
 */
interface Outgoing {
  readonly id: number;
  readonly packets: readonly Uint8Array[];
  readonly samples: number;
  /** The next packet to go down. */
  at: number;
  readonly last: boolean;
  readonly failed?: string;
  /** What this piece says and where its words start (an estimate), sent with its first sound so the device can follow the words. */
  readonly caption?: LineCaption;
  /** The text of this piece (and of any short ones joined to it): remembered as heard once its first sound goes down. Never logged. */
  readonly said?: string;
}

/**
 * The caption of a piece, or of two joined when the first made no whole frame. When the two would not fit one unit, the newer
 * piece's own caption goes alone (the short held one is a word or two), so the phone never gets a piece's sound without its words.
 */
function captionOf(held: LineCaption | undefined, next: LineCaption): LineCaption {
  if (held === undefined) return next;
  const text = `${held.text} ${next.text}`;
  const wordsMs = [...(held.wordsMs ?? []), ...(next.wordsMs ?? [])];
  if (text.length > LINE_CAPTION_MAX_CHARS || wordsMs.length > LINE_CAPTION_WORDS_MAX) return next;
  return { ...held, text, wordsMs };
}

/** What one unit has taken so far: its bytes against its area, and the one caption it carries. */
interface Room {
  bytes: number;
  readonly area: number;
  line?: LineCaption;
  /** The text of every piece whose first sound this unit carries. */
  readonly said: string[];
}

/** A piece with nothing to say: a line's end or its failure. */
const none = (id: number, failed?: string): Outgoing => ({
  id,
  packets: [],
  samples: 0,
  at: 0,
  last: true,
  ...(failed === undefined ? {} : { failed }),
});

/**
 * Where the ids of the machine's OWN lines (the speaker lock's question and its re-learn sentence) begin. The device names the line it
 * was playing by ITS id (its own counter, from 0, growing for the whole stream), so an own line takes an id from this range, which no
 * device line reaches: a cut that names one is told apart from a cut of the reply without a guess, and the device still plays the line
 * (it ignores only sound with an id below its last hush, and the device's counter stays far below this).
 */
const OWN_LINE_ID_BASE = 2_000_000_000;

/** How much of a line's first piece is encoded (and queued) before the rest: one second, 25 frames. */
const FIRST_HEAD_SAMPLES = 25 * UNIT_SAMPLES;

/**
 * How long after the first sound of a run went down the phone may still not be playing it (the downlink, its decoder and its
 * output). Speech that starts inside it may have begun before the person heard anything, so it is never counted as overlap.
 */
const PLAY_START_MARGIN_MS = 500;
/** Speech that starts this close to the projected end of the sound is not certainly over it: a short answer there is kept. */
const PLAY_END_MARGIN_MS = 300;
/** A turn that began this close (either side) to a stop the keyword spotter heard is that same spoken stop, not a second one. */
const SPOTTED_SLACK_MS = 600;
/**
 * SENDING AHEAD: finished sound goes down as soon as it is made, until the phone holds this much that it has not played (playing
 * time). A connection that stops for less than that is then not heard. The phone plays it in order, silences it by itself the moment
 * the person stops the reply, and ignores what still arrives of it.
 */
export const SEND_AHEAD_MS = 2_000;
/** The slow link class goes ahead by one unit a tick: its line is for the words and the microphone too. */
const SLOW_CLASS_AHEAD_UNITS = 1;

/** How many runs of sound are remembered: speech onset is looked up a second or two late, never further back. */
const RUNS_KEPT = 4;

/** One unbroken run of sound as the phone plays it: from its first sound to where the sound sent so far runs out (stream clock). */
interface PlayRun {
  readonly start: number;
  end: number;
  /** A hush stopped it: sound after it is a new reply, never more of this one. */
  hushed: boolean;
}

/** What the reply voice needs from the stream that owns it. */
export interface ReplyOutHost {
  readonly reply: ReplySpeakerApi | undefined;
  readonly clock: Pick<Clock, 'after' | 'nowMs'>;
  readonly streamId: string;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
  readonly ended: () => boolean;
  /** The link class is the slow one ({@link SLOW_CLASS_AHEAD_UNITS}). */
  readonly slowClass: () => boolean;
  /** The person cut the reply off (`voiced`: by the words of that spoken turn): tell the ferret what was heard once nobody is speaking, `ms` from now. */
  readonly noteSoon: (ms: number, voiced?: number) => void;
  /** The pause that ends a turn, in milliseconds (the cut-off note waits for it). */
  readonly pauseMs: () => number;
  /** Samples (any number: the last frame is zero padded) to Opus packets, one per 40 ms frame, in order. Rejects when the codec is gone. */
  readonly encode: (samples: Int16Array) => Promise<Uint8Array[]>;
  /** Bytes the socket holds that have not gone yet, and how many is too many (2 s of units): beyond it no new sound is made. */
  readonly backlogBytes: () => number;
  readonly backlogLimitBytes: () => number;
  /** The audio area of this stream's downlink unit, in bytes: the packets of one unit never exceed it. */
  readonly areaBytes: () => number;
  /**
   * Sound is ready and the phone is silent or about to run dry: send a unit now instead of at the next 200 ms tick (the tick that
   * follows goes on as ever, so the unit's shape and the downlink's cadence do not change; only the wait of up to 200 ms does).
   */
  readonly soundReady?: () => void;
}

export class ReplyOut {
  /** What the person has heard of the reply, and the note for the ferret when they cut it off. Words stay here, in memory. */
  readonly said: Said = createSaid();
  private replyState: ReplyState | undefined;
  /** A load of the reply voice is running (also one that was given up on): there is never a second one. */
  private loading = false;
  /** Whether a line may start a new load while the voice is absent: not when nothing is installed. */
  private mayRetry = true;
  /** What a line is told that finds the voice absent. */
  private absentWhy: typeof LINE_ABSENT | typeof LINE_NO_ROOM | typeof LINE_TOO_SLOW = LINE_ABSENT;
  /** Nothing is installed that could speak, or it is being installed. */
  private missing: 'not_installed' | 'installing' | undefined;
  /** The person wants this machine's voice also when it is too slow. */
  private anyway = false;
  /** The load that runs measures a machine again that was too slow until now. */
  private slowSoFar = false;
  /** Where (capture clock, ms) the keyword spotter's bare stop began: its own turn owes the ferret that stop (`StopAlone`). */
  private spottedAt: number | undefined;
  /** The turn `dropOver` last dropped was the speech detector's own turn on that same stop: it owes the ferret nothing more. */
  sameStop = false;
  private readonly spokenQueue: { id: number; text: string }[] = [];
  private readonly outgoing: Outgoing[] = [];
  private outgoingSamples = 0;
  private draining = false;
  /** Bumped by every hush: a line being made when it changed is thrown away, never queued. */
  private hushes = 0;
  /** Lines the device took back before any of their sound went down: the one being made is thrown away when it finishes. */
  private readonly dropped = new Set<number>();
  /** The line being made right now. */
  private making: number | undefined;
  /** Whoever says lines of its own choosing (the ferret's tail) hears the person cut the reply off, so it stops saying that turn. */
  private readonly cutListeners = new Set<() => void>();
  /** Lets the voice go when the stream ends. */
  private releaseHold: (() => void) | undefined;
  /** Stops the clock of the step the loading voice is in (an old one freeing its model, or the load itself). */
  private stopStep: (() => void) | undefined;
  /** Stops the clock of each line that came while the voice was loading. */
  private readonly stopLines: (() => void)[] = [];
  /**
   * The id of the next line the MACHINE chose to say (from the ferret's tail), and the lines whose first sound already went down.
   * A line stays here after its last sound too, until a hush or a drop: it was heard, and the machine must never take it back
   * (a heard line is what the barge-in note reports). Bounded to the newest `BEGAN_MAX`: the machine holds far fewer waiting.
   */
  private nextId = 0;
  /** The id of the next line of the machine's OWN ({@link OWN_LINE_ID_BASE}). */
  private nextOwnId = OWN_LINE_ID_BASE;
  private readonly began = new Set<number>();
  /**
   * The runs of sound the phone plays, projected from what went down (newest last), for {@link playingAt}. A phone plays the
   * sound it is sent back to back, from when it arrives, so each unit sent extends the run by its own length; one sent after the
   * run ran out starts a new run. A hush ends the run where it is: the phone stopped its player when it sent the hush.
   */
  private readonly runs: PlayRun[] = [];
  /** The words of the sound that went down, kept past a hush for the echo check. */
  private readonly echo: EchoMemory;
  /** Sound that went down and may not have played yet: whose it is, and when it plays (stream clock). */
  private sent: { readonly id: number; readonly from: number; readonly to: number }[] = [];
  /** How many lines were made whole and queued: the stream's end log says it. */
  private made = 0;
  /** What the reply sounded like, in numbers: the line of counts at the end of the call. */
  private readonly tally = new CallTally();

  constructor(private readonly host: ReplyOutHost) {
    this.echo = new EchoMemory(() => host.clock.nowMs());
  }

  /** Hears the person cutting the reply off (a hush with a cut). Returns how to stop. */
  onCut(listener: () => void): () => void {
    this.cutListeners.add(listener);
    return () => void this.cutListeners.delete(listener);
  }

  get state(): ReplyState | undefined {
    return this.replyState;
  }

  /** Why it does not speak (`ReplyWhySchema`), or `undefined` when it does or nothing speaks against it. */
  get why(): ReplyWhy | undefined {
    if (this.replyState === 'ready' || this.replyState === undefined) return undefined;
    if (this.missing !== undefined) return this.missing;
    if (this.replyState === 'loading') return this.slowSoFar ? 'too_slow' : undefined;
    if (this.absentWhy === LINE_NO_ROOM) return 'no_memory';
    return this.absentWhy === LINE_TOO_SLOW ? 'too_slow' : 'not_started';
  }

  /**
   * Whether the reply was CERTAINLY being heard at `atMs` (the stream clock): inside a run of sound that went down, past its first
   * {@link PLAY_START_MARGIN_MS} and short of its last {@link PLAY_END_MARGIN_MS}. Only EVIDENCE OF PLAYBACK counts, never a line
   * merely waiting or being made, and a hush ends it: a "yes" said before the first sound, right after a hush, or once the sound
   * ran out is an answer, and dropping it would lose a message. Speech that STARTED while this is true was said over the reply; a
   * "mm-hm" in it is a backchannel, not a message. Every uncertainty (latency both ways, a phone that paused its sound) makes the
   * phone play LATER than this projects, so an answer is never dropped for it.
   */
  playingAt(atMs: number): boolean {
    return this.runs.some(run => atMs >= run.start + PLAY_START_MARGIN_MS && atMs <= run.end - PLAY_END_MARGIN_MS);
  }

  /** How much of the sound that went down the phone has not played yet, in milliseconds of playing. */
  private aheadMs(): number {
    const run = this.runs.at(-1);
    return run === undefined || run.hushed ? 0 : Math.max(0, run.end - this.host.clock.nowMs());
  }

  /**
   * How many more units with sound may go down now, ahead of their time ({@link SEND_AHEAD_MS}). None while the socket still holds
   * more than one unit: a line that does not carry what it has is given nothing more.
   */
  aheadUnits(): number {
    if (this.outgoing.length === 0 || this.host.backlogBytes() > this.host.backlogLimitBytes() / 10) return 0;
    const room = Math.ceil((SEND_AHEAD_MS - this.aheadMs()) / TICK_MS);
    return Math.max(0, this.host.slowClass() ? Math.min(SLOW_CLASS_AHEAD_UNITS, room) : room);
  }

  /** The phone holds enough, or the next thing to say is that a line FAILED: that never overtakes the sound before it. */
  private waits(): boolean {
    const ahead = this.aheadMs();
    return ahead >= SEND_AHEAD_MS || (ahead > TICK_MS && this.outgoing[0]?.failed !== undefined);
  }

  /** A unit with these parts went down now, carrying `room`: the run is extended and what the unit says is remembered from when it plays. */
  private played(parts: readonly ReplyAudioPart[], room: Room): void {
    const now = this.host.clock.nowMs();
    const ran = this.runs.at(-1);
    const samples = parts.reduce((sum, part) => sum + part.samples, 0);
    const ends = parts.at(-1);
    if (ends !== undefined && ends.id < OWN_LINE_ID_BASE) this.tally.sound(now, samples);
    this.extendRun(samples);
    const run = this.runs.at(-1);
    if (run === undefined) return;
    const { end } = run;
    let from = ran === run ? end - (samples / SECOND) * 1_000 : run.start;
    const starts = from;
    this.sent = this.sent.filter(each => each.to > now);
    for (const part of parts) {
      const to = from + (part.samples / SECOND) * 1_000;
      if (part.samples > 0) this.sent.push({ id: part.id, from, to });
      from = to;
    }
    // A unit that opens no piece carries on the one before it, whose sound now runs as far as the run does. Every hush starts a
    // new reply: its replacement never inherits the cut one's words.
    if (room.said.length === 0) this.echo.extend(end);
    for (const text of room.said) this.echo.line(text, this.hushes, starts, end);
  }

  /** The phone throws the sound of this line away: what comes after it plays that much sooner. */
  private unsend(id: number): void {
    const now = this.host.clock.nowMs();
    const run = this.runs.at(-1);
    let back = 0;
    this.sent = this.sent.flatMap(each => {
      if (each.id === id && each.to > now) {
        back += each.to - Math.max(now, each.from);
        return [];
      }
      return [{ id: each.id, from: each.from - back, to: each.to - back }];
    });
    if (run !== undefined) run.end = Math.max(Math.min(run.end, now), run.end - back);
  }

  /**
   * Whether `atMs` (the stream clock) falls in a run of sound, or within {@link ECHO_TAIL_MS} after one ends: where the reply's own
   * words can come back through the microphone. Wider than {@link playingAt}, which must never drop an answer.
   */
  nearReply(atMs: number | undefined): boolean {
    return atMs !== undefined && this.runs.some(run => atMs >= run.start && atMs <= run.end + ECHO_TAIL_MS);
  }

  /** How long after the end of the newest run of reply sound `atMs` lies (0 or less: inside it); `undefined` when no run began before. */
  sinceEndMs(atMs: number | undefined): number | undefined {
    if (atMs === undefined) return undefined;
    const run = this.runs.findLast(each => each.start <= atMs);
    return run === undefined ? undefined : Math.round(atMs - run.end);
  }

  /** {@link nearReply} for a moment `offsetMs` from `onsetMs` (a turn's onset; the offset may be before it): `undefined` when the onset could not be placed. */
  nearFrom(onsetMs: number | undefined): (offsetMs: number) => boolean | undefined {
    return offsetMs => (onsetMs === undefined ? undefined : this.nearReply(onsetMs + offsetMs));
  }

  /** The words the reply's own sound said around `atMs` (the echo window): what a keyword heard there may be only the reply coming back. */
  echoWords(atMs: number | undefined): readonly string[] {
    return this.echo.recent(atMs);
  }

  /**
   * The keyword spotter heard a bare stop that began at `onsetMs` (capture clock): its own turn carries it (the cut note, or the
   * machine's own send of it), so the speech detector's own turn on the same audio is that stop, never a second one ({@link dropOver}).
   */
  spotted(onsetMs: number | undefined): void {
    this.spottedAt = onsetMs;
  }

  /**
   * Whether a finished turn that began at `onset` (the stream clock) is no message: noise or a bare "Stop." said over the reply, or
   * the reply's own words coming back through the microphone, over it or in its tail. Only a chat turn is ever dropped.
   */
  dropOver(
    turn: {
      readonly text: string;
      readonly purpose: string | undefined;
      readonly over: boolean;
      readonly onset: number | undefined;
      readonly turn: number;
      /** Read from the page's own marks when it has them: the turn began inside the reply's sound or its echo tail. Otherwise the daemon's projection decides. */
      readonly near?: boolean;
      /** Numbers the log line of an echo drop carries besides its own (never a word). */
      readonly detail?: Readonly<Record<string, string | number | boolean>>;
    },
    /** Every word the engine heard, before the speaker lock kept only the caller's: the lock may remove words, never let an echo through. */
    whole?: string,
  ): OverReplyDrop | undefined {
    const same =
      this.spottedAt !== undefined &&
      turn.onset !== undefined &&
      Math.abs(turn.onset - this.spottedAt) <= SPOTTED_SLACK_MS;
    this.sameStop = same && turn.purpose === 'chat' && (isStopOnly(turn.text) || isStopWordOnly(turn.text));
    if (this.sameStop) return 'stop_word';
    const input = {
      text: turn.text,
      chat: turn.purpose === 'chat',
      over: turn.over,
      near: turn.near ?? this.nearReply(turn.onset),
      detail: turn.detail ?? {},
      recent: this.echo.recent(turn.onset),
      recentRead: this.echo.recentRead(turn.onset),
      log: this.host.log,
      stream: this.host.streamId,
      turn: turn.turn,
    };
    const drop = overReplyDrop(input);
    if (drop !== undefined || whole === undefined || whole === turn.text) return drop;
    // Trimmed to the caller's words, an echo can shrink below what the check recognises ("Cedar Hall" -> "Hall"): the whole is read too.
    return overReplyDrop({ ...input, text: whole }) === 'echo' ? 'echo' : undefined;
  }

  /**
   * Whether a finished chat turn that began at `onset` and was NOT dropped over the reply is a bare "stop" with nothing playing to
   * cut: the person stopping the ferret (its timers and watchers), never the reply's own "stop" coming back in the tail.
   */
  stopsIdle(text: string, purpose: string | undefined, onset: number | undefined): boolean {
    if (purpose !== 'chat' || !isStopOnly(text)) return false;
    return !(this.nearReply(onset) && this.echo.recent(onset).includes('stop'));
  }

  private extendRun(samples: number): void {
    if (samples <= 0) return;
    const now = this.host.clock.nowMs();
    const ms = (samples / SECOND) * 1_000;
    const run = this.runs.at(-1);
    // A unit that goes down within a tick of the run running out continues it: the downlink paces sound in real time, so the
    // next unit lands just as the last one ends, and a gap that short is not heard as the reply stopping.
    if (run !== undefined && !run.hushed && now <= run.end + TICK_MS) {
      run.end = Math.max(run.end, now) + ms;
      return;
    }
    this.runs.push({ start: now, end: now + ms, hushed: false });
    if (this.runs.length > RUNS_KEPT) this.runs.shift();
  }

  /** The numbers of the reply so far (`call-counts.ts`), for the end of the call. */
  counts(): CallCounts {
    return this.tally.counts();
  }

  /** Lines the machine finished making, for the stream's end log. */
  get linesSpoken(): number {
    return this.made;
  }

  /** A stream that asked for the machine's voice: learn whether there is one, and load it now so the first line is not what waits. */
  begin(anyway = false): void {
    const reply = this.host.reply;
    this.anyway = anyway;
    if (reply === undefined) {
      this.replyState = 'absent';
      this.mayRetry = false;
      this.missing = 'not_installed';
      return;
    }
    // The voice stays in memory for as long as this stream is open (V2): it is not unloaded after 10 idle minutes mid-conversation.
    // It may make room for hearing while this call opens: whose voice reads is then decided anew, before the first line.
    this.releaseHold = reply.hold?.(() => {
      if (this.replyState === 'ready' && !this.host.ended()) this.load(reply);
    });
    this.load(reply);
  }

  /**
   * One load of the voice. It is the only one at a time (`loading`). A load that misses its deadline gives the lines waiting back to
   * the device, but it is not abandoned: if it ends well after all, the stream is ready after all (2026-12-25: a voice that loads
   * too slowly was silent for the rest of the call). A load that FAILS leaves the stream absent until a line comes ({@link wake}).
   */
  private load(reply: ReplySpeakerApi): void {
    this.replyState = 'loading';
    this.loading = true;
    this.mayRetry = true;
    this.absentWhy = LINE_ABSENT;
    this.slowSoFar = false;
    this.missing = undefined;
    const began = this.host.clock.nowMs();
    let settled = false;
    /** Says what happened to the load, once, whichever way it went. */
    const settle = (outcome: 'ready' | 'absent' | 'timeout', code?: string): boolean => {
      if (settled) return false;
      settled = true;
      this.stopClocks();
      this.host.log.info('voice.reply.warm', {
        stream: this.host.streamId,
        ms: Math.round(this.host.clock.nowMs() - began),
        outcome,
        ...(code === undefined ? {} : { code }),
      });
      return !this.host.ended();
    };
    // A load that never answers must not leave the stream on "loading" for ever: the lines waiting go to the device.
    const giveUp = (): void => {
      if (!settle('timeout', LINE_SLOW)) return;
      this.slow();
    };
    this.stopStep = this.host.clock.after(milliseconds(FREE_DEADLINE_MS), giveUp);
    void (async () => {
      try {
        // Only a voice that is NOT installed brings no load. One that is installing (the fast voice downloading on a computer that has
        // the slow one: its files are on the disk and work, also for a call opened meanwhile) or that failed goes on: warm() loads
        // what is there and throws when nothing is, and then the next line tries again.
        const { state, tooSlow } = await reply.view();
        this.slowSoFar = tooSlow === true && !this.anyway;
        if (state === 'installing') this.missing = 'installing';
        if (state === 'not_installed') {
          this.mayRetry = false;
          this.missing = 'not_installed';
          throw new Error('not installed');
        }
        await reply.freed?.();
        if (this.host.ended()) {
          this.loading = false;
          return; // the call is over: no voice is loaded for nobody
        }
        if (!settled) {
          this.stopStep?.();
          this.stopStep = this.host.clock.after(milliseconds(WARM_DEADLINE_MS), giveUp);
        }
        await reply.warm(this.anyway ? { anyway: true } : undefined);
        this.loading = false;
        if (this.host.ended()) return;
        if (settle('ready')) {
          this.replyState = 'ready';
          this.drain();
          return;
        }
        // It missed its deadline and ended well after it: the voice is there after all (and the log says how late).
        this.host.log.info('voice.reply.warm', {
          stream: this.host.streamId,
          ms: Math.round(this.host.clock.nowMs() - began),
          outcome: 'late',
        });
        this.stopClocks();
        this.replyState = 'ready';
        this.drain();
      } catch (error) {
        this.loading = false;
        const code = codeOf(error);
        // THE ONE PLACE that says why there is no speaking.
        this.absentWhy = code === 'no_memory' ? LINE_NO_ROOM : LINE_ABSENT;
        if (code === 'too_slow') {
          // It stays so for this call: no line starts another load, and what was loaded to measure it need not wait for the call's end.
          this.absentWhy = LINE_TOO_SLOW;
          this.mayRetry = false;
          this.letGo();
        }
        if (!settle('absent', code)) {
          // It was given up on before. A line that came since is waiting for it (see wake): it goes to the device now.
          if (this.replyState === 'loading' && !this.host.ended()) {
            this.stopClocks();
            this.replyState = 'absent';
            this.failQueued(this.absentWhy);
          }
          return;
        }
        this.replyState = 'absent';
        this.failQueued(this.absentWhy);
      }
    })();
  }

  /** The load is too slow: the lines waiting go to the device, and the next line may try again. */
  private slow(): void {
    this.replyState = 'absent';
    this.mayRetry = true;
    this.failQueued(LINE_SLOW);
  }

  /**
   * A line comes while the voice is absent for a reason that can pass (a load that was too slow, or that failed): it starts a new
   * load, one at a time, and waits as it does while the voice loads. With no voice installed nothing is loaded.
   */
  private wake(): void {
    const reply = this.host.reply;
    if (reply === undefined || this.replyState !== 'absent' || !this.mayRetry || this.host.ended()) return;
    if (!this.loading) {
      this.load(reply);
      return;
    }
    // The load that was given up on is still running: wait for it, with a deadline of its own.
    this.replyState = 'loading';
    this.stopStep?.();
    this.stopStep = this.host.clock.after(milliseconds(WARM_DEADLINE_MS), () => {
      this.stopStep = undefined;
      if (this.replyState === 'loading') this.slow();
    });
  }

  /** The stream ended: the voice may be unloaded again after its idle minutes. */
  end(): void {
    this.stopClocks();
    this.letGo();
  }

  /** The voice is not kept in memory for this stream any longer. */
  private letGo(): void {
    this.releaseHold?.();
    this.releaseHold = undefined;
  }

  private stopClocks(): void {
    this.stopStep?.();
    this.stopStep = undefined;
    for (const stop of this.stopLines.splice(0)) stop();
  }

  /** One text frame after the start record: a line to speak, "stop speaking", or "do not speak that line". */
  onFrame(text: string): void {
    const frame = decodeLineFrame(text);
    if (frame.t === 'hush') {
      this.hush(frame.cut, frame.turn);
      return;
    }
    if (frame.t === 'drop') {
      this.drop(frame.id);
      return;
    }
    if (frame.t === 'played') {
      // What the person heard of the holes, in numbers: it only goes into the line of counts at the end of the call.
      this.tally.played(frame);
      return;
    }
    this.wake();
    const refusal = this.refusalFor();
    if (refusal !== undefined) {
      this.failLine(frame.id, refusal);
      return;
    }
    this.enqueue(frame.id, frame.text, true);
  }

  private refusalFor(): string | undefined {
    return this.replyState === 'absent'
      ? this.absentWhy
      : this.spokenQueue.length >= SPEAK_QUEUE_MAX
        ? LINE_QUEUE_FULL
        : undefined;
  }

  private enqueue(id: number, text: string, counted: boolean): void {
    if (counted) {
      this.said.line(id, text);
      this.tally.asked(this.host.clock.nowMs());
    }
    const line = { id, text };
    this.spokenQueue.push(line);
    if (this.replyState === 'loading')
      this.stopLines.push(
        this.host.clock.after(milliseconds(WARM_DEADLINE_MS), () => {
          const at = this.spokenQueue.indexOf(line);
          if (at === -1) return; // hushed or taken back meanwhile
          this.spokenQueue.splice(at, 1);
          this.failLine(id, LINE_SLOW);
        }),
      );
    this.drain();
  }

  /**
   * A line the machine itself chose to say (the ferret's tail, V-3): it takes the next id and is made like a line the device sent.
   * `undefined` when it cannot be taken (no reply voice, or too many lines wait): nothing was queued and it is left as text.
   */
  say(text: string): number | undefined {
    this.wake();
    if (this.refusalFor() !== undefined) return undefined;
    const id = this.nextId;
    this.nextId += 1;
    this.enqueue(id, text, true);
    return id;
  }

  /**
   * A line that is the machine's OWN (the speaker lock's question and its re-learn sentence), not the ferret's reply: spoken like any
   * line, but it takes an id from {@link OWN_LINE_ID_BASE} and is never counted in what the person heard of a reply, so a cut that
   * names it makes no cut note and leaves the reply's lines as they were.
   */
  sayOwn(text: string): void {
    if (this.refusalFor() !== undefined) return;
    const id = this.nextOwnId;
    this.nextOwnId += 1;
    this.enqueue(id, text, false);
  }

  /** The machine takes a line it chose back (a newer line outdated it): nothing of it is sent unless the person already heard its start. */
  dropLine(id: number): void {
    this.drop(id);
  }

  /** Whether any sound of this line has gone down already, finished or not (a line the person has begun to hear is never taken back). */
  hasStarted(id: number): boolean {
    return this.began.has(id);
  }

  /**
   * The person talked over the reply (barge-in): every line not yet spoken, and every sound not yet sent, is dropped, and the
   * line being made is thrown away when it finishes. Nothing is reported back: the device has already stopped playing, and
   * ignores any sound of a line it sent before it hushed. With `cut` the PERSON stopped it, and the ferret is told what was heard
   * (the note rides the next message, or goes alone once nobody is speaking); without, a reading was replaced.
   */
  private hush(cut?: SpeechCut, voiced?: number): void {
    if (cut === undefined) this.said.clear();
    else {
      // A cut of the machine's own line is no cut of the reply: nothing is told and the reply's lines are left as they were.
      const own = 'samples' in cut && cut.id >= OWN_LINE_ID_BASE;
      if (!own && this.said.cut(cut)) this.host.noteSoon(this.host.pauseMs(), voiced);
      for (const listener of [...this.cutListeners]) listener();
    }
    this.hushes += 1;
    this.host.log.info('voice.stream.hush', {
      stream: this.host.streamId,
      cut: cut !== undefined,
      dropped: this.spokenQueue.length + this.outgoing.length,
    });
    // The phone stopped its player before it sent this: nothing of the run is heard after now.
    const run = this.runs.at(-1);
    const now = this.host.clock.nowMs();
    if (run !== undefined) {
      run.end = Math.min(run.end, now);
      run.hushed = true;
    }
    this.sent = [];
    this.echo.cut(now);
    this.dropped.clear();
    this.began.clear();
    this.spokenQueue.length = 0;
    this.outgoing.length = 0;
    this.outgoingSamples = 0;
  }

  /**
   * One line is no longer wanted (a newer progress line outdated it): it is taken out of the queue, any sound made for it is not
   * sent, and the line being made is thrown away when it finishes. The device decides WHEN to ask (never for a line it has heard,
   * and it discards every sound of one it takes back), so whatever of this line is on its way was never heard. Nothing is reported back.
   */
  private drop(id: number): void {
    this.said.skip(id);
    this.began.delete(id);
    this.dropped.add(id);
    this.unsend(id);
    const waiting = this.spokenQueue.findIndex(line => line.id === id);
    if (waiting !== -1) this.spokenQueue.splice(waiting, 1);
    for (let at = this.outgoing.length - 1; at >= 0; at -= 1) {
      const sound = this.outgoing[at];
      if (sound?.id !== id) continue;
      this.outgoingSamples -= Math.max(0, sound.samples - sound.at * UNIT_SAMPLES);
      this.outgoing.splice(at, 1);
    }
    // Only the line being made still has to remember it was dropped; for any other there is nothing left to throw away.
    if (this.making !== id) this.dropped.delete(id);
  }

  private failQueued(code: string): void {
    for (const line of this.spokenQueue.splice(0)) this.failLine(line.id, code);
  }

  /** The device reads this line instead, and the log says why. */
  private failLine(id: number, code: string): void {
    this.logRefused(id, code);
    this.queueSound(none(id, code));
  }

  /** A line the machine would not say, told by its code: which refusal reached the phone is what tells a switch's causes apart. Never its words. */
  private logRefused(line: number, code: string): void {
    this.host.log.info('voice.stream.line_refused', { stream: this.host.streamId, line, code });
  }

  private queueSound(sound: Outgoing): void {
    this.outgoing.push(sound);
    this.outgoingSamples += sound.samples;
  }

  private congested(): boolean {
    return this.host.backlogBytes() > this.host.backlogLimitBytes();
  }

  /**
   * Waits while the socket holds more than 2 s of units (back-pressure with no kernel edit: `bufferedBytes()` is already there).
   * Only NEW synthesis waits: a line already being made finishes, and nothing already queued is dropped. Ends at once when the
   * stream does or the person hushes.
   */
  private async room(hushes: number): Promise<void> {
    // Not congested (the usual case): no wait at all, not even a turn of the event loop.
    while (!this.host.ended() && hushes === this.hushes && this.congested())
      await new Promise<void>(resolve => this.host.clock.after(milliseconds(TICK_MS), resolve));
  }

  /** Lines are made one at a time, in the order they were sent, and no faster than the downlink can carry them away. */
  /** Nobody waits for it: a line that fails in a way nobody foresaw is lost alone, and the next one is spoken. */
  private drain(): void {
    this.drainAll().catch(() => this.host.log.info('voice.reply.drain_failed', { stream: this.host.streamId }));
  }

  private async drainAll(): Promise<void> {
    if (this.draining || this.replyState !== 'ready') return;
    this.draining = true;
    try {
      for (;;) {
        if (this.host.ended()) return;
        const next = this.spokenQueue[0];
        if (next === undefined) return;
        if (this.outgoingSamples > OUTGOING_MAX) {
          await new Promise<void>(resolve => this.host.clock.after(milliseconds(TICK_MS), resolve));
          continue;
        }
        if (this.congested()) {
          await this.room(this.hushes);
          if (this.spokenQueue[0] !== next) continue;
        }
        this.spokenQueue.shift();
        await this.speakLine(next.id, next.text);
      }
    } finally {
      this.draining = false;
    }
  }

  private async speakLine(id: number, text: string): Promise<void> {
    const reply = this.host.reply;
    const hushes = this.hushes;
    const pieces = splitForSpeech(text);
    this.making = id;
    try {
      await this.speakPieces(reply, hushes, id, pieces);
    } finally {
      this.making = undefined;
      this.dropped.delete(id);
    }
  }

  private async speakPieces(
    reply: ReplySpeakerApi | undefined,
    hushes: number,
    id: number,
    pieces: readonly string[],
  ): Promise<void> {
    if (reply === undefined || pieces.length === 0) {
      this.queueSound(none(id, reply === undefined ? LINE_ABSENT : undefined));
      return;
    }
    // Sound short of a whole 40 ms frame waits for the line's next piece, so a frame never straddles a gap; the last piece pads its own.
    let carry = new Int16Array(0);
    // Where this piece sits in the line: the sound before it, and the characters before it (pieces read back with one space).
    let lineSamples = 0;
    let lineChars = 0;
    const lineTotal = pieces.join(' ').length;
    let held: LineCaption | undefined;
    let heldText = '';
    for (const [index, piece] of pieces.entries()) {
      if (index > 0 && this.congested()) await this.room(hushes);
      let made: Awaited<ReturnType<typeof reply.speak>>;
      try {
        made = await reply.speak(piece);
      } catch (error) {
        this.speakFailed(hushes, id, index, codeOf(error));
        return;
      }
      if (this.host.ended() || hushes !== this.hushes) return;
      if (this.dropped.has(id)) return;
      const samples = toInt16(made.samples);
      this.tally.piece(made.speakMs, (samples.length / SECOND) * 1000, made.engine, made.pace);
      // Milliseconds and counts only: what was said never reaches a log.
      this.host.log.info('voice.stream.spoke', {
        stream: this.host.streamId,
        line: id,
        piece: index,
        speakMs: Math.round(made.speakMs),
        audioMs: Math.round((samples.length / SECOND) * 1000),
      });
      const last = index === pieces.length - 1;
      const joined = new Int16Array(carry.length + samples.length);
      joined.set(carry, 0);
      joined.set(samples, carry.length);
      const whole = last ? joined.length : joined.length - (joined.length % UNIT_SAMPLES);
      carry = joined.slice(whole);
      // The FIRST piece of a line is encoded in two parts, its first second alone, so its first sound does not wait for the rest of
      // the piece to be encoded (55 to 180 ms measured). The second part has four ticks (800 ms) to be ready: it takes far less.
      const head = index === 0 && whole >= FIRST_HEAD_SAMPLES * 2 ? FIRST_HEAD_SAMPLES : whole;
      let packets: Uint8Array[] = [];
      try {
        if (head > 0) packets = await this.host.encode(joined.subarray(0, head));
      } catch (error) {
        this.speakFailed(hushes, id, index, codeOf(error));
        return;
      }
      if (this.host.ended() || hushes !== this.hushes || this.dropped.has(id)) return;
      this.said.made(id, samples.length);
      const words = wordsOf(piece);
      const caption: LineCaption | undefined =
        piece.length > LINE_CAPTION_MAX_CHARS || words.length > LINE_CAPTION_WORDS_MAX
          ? undefined
          : {
              id,
              offset: lineChars,
              total: lineTotal,
              text: piece,
              wordsMs: wordStartsMs(piece, samples, lineSamples),
            };
      lineSamples += samples.length;
      lineChars += piece.length + 1;
      // A piece too short to make a whole frame has no packet to carry its caption: it goes with the next piece's.
      if (caption !== undefined) held = captionOf(held, caption);
      heldText = heldText === '' ? piece : `${heldText} ${piece}`;
      if (whole > 0 || last) {
        const said = heldText;
        // Nothing queued and the phone about to run dry (or silent already): this sound does not wait for the tick.
        const early = this.outgoing.length === 0 && this.aheadMs() < TICK_MS;
        this.queueSound({
          id,
          packets,
          samples: head,
          at: 0,
          last: last && head === whole,
          said,
          ...(held === undefined ? {} : { caption: held }),
        });
        held = undefined;
        heldText = '';
        if (early && head > 0) this.host.soundReady?.();
      }
      if (head < whole) {
        let rest: Uint8Array[];
        try {
          rest = await this.host.encode(joined.subarray(head, whole));
        } catch (error) {
          // Its first part is queued already: this failure is the line's second, not its first.
          this.speakFailed(hushes, id, index + 1, codeOf(error));
          return;
        }
        if (this.host.ended() || hushes !== this.hushes || this.dropped.has(id)) return;
        this.queueSound({ id, packets: rest, samples: whole - head, at: 0, last });
      }
      if (last) {
        this.made += 1;
        this.tally.lineMade();
      }
    }
  }

  /** A piece the voice or the codec could not make: the line fails (the device reads it) and the log says why, in a code and never in words. */
  private speakFailed(hushes: number, id: number, index: number, code: string): void {
    if (this.host.ended() || hushes !== this.hushes) return;
    this.host.log.info('voice.stream.speak_failed', { stream: this.host.streamId, line: id, piece: index, code });
    if (index === 0) this.said.skip(id);
    this.queueSound(none(id, LINE_FAILED));
  }

  private markBegan(id: number): void {
    this.began.delete(id);
    this.began.add(id);
    if (this.began.size <= BEGAN_MAX) return;
    const oldest = this.began.values().next();
    if (oldest.done !== true) this.began.delete(oldest.value);
  }

  /**
   * The next 200 ms of sound for the downlink: one line's, up to five 40 ms packets from as many of its pieces as fill the unit.
   * Nothing while the phone still holds {@link SEND_AHEAD_MS} of it.
   */
  nextSound():
    | { readonly audio: ReplyAudio; readonly packets: readonly Uint8Array[]; readonly line?: LineCaption }
    | undefined {
    const head = this.outgoing[0];
    if (head === undefined || this.waits()) return undefined;
    const packets: Uint8Array[] = [];
    const room: Room = { bytes: 0, area: this.host.areaBytes(), said: [] };
    const audio = this.takePart(head.id, packets, room);
    // A line's last unit is rarely full: the rest of its 200 ms carries the start of the NEXT line (already made: synthesis runs
    // ahead), so two lines of one reply play back to back and the downlink never idles between them. A failure rides alone.
    const follow = this.outgoing[0];
    if (
      audio.last &&
      audio.failed === undefined &&
      packets.length < FRAMES_PER_TICK &&
      follow !== undefined &&
      follow.failed === undefined &&
      follow.packets.length > follow.at
    ) {
      const next = this.takePart(follow.id, packets, room);
      this.played([audio, next], room);
      const line = room.line === undefined ? {} : { line: room.line };
      return next.samples > 0 ? { audio: { ...audio, next }, packets, ...line } : { audio, packets, ...line };
    }
    this.played([audio], room);
    return { audio, packets, ...(room.line === undefined ? {} : { line: room.line }) };
  }

  /** Takes the packets of one line's next sound into `packets`, as many as the unit has room for. */
  private takePart(id: number, packets: Uint8Array[], room: Room): ReplyAudioPart {
    let samples = 0;
    let last = false;
    let failed: string | undefined;
    while (this.outgoing[0]?.id === id && packets.length < FRAMES_PER_TICK) {
      const piece = this.outgoing[0];
      if (piece === undefined) break;
      const packet = piece.packets[piece.at];
      if (packet !== undefined) {
        // A packet never makes a unit bigger than its area: it waits for the next unit.
        if (room.bytes + packet.length > room.area) break;
        // One caption rides a unit (across a line and the start of the next): a second piece's first sound waits for the next one.
        const opens = piece.at === 0 && piece.caption !== undefined;
        if (opens && room.line !== undefined) break;
        if (opens) room.line = piece.caption;
        if (piece.at === 0 && piece.said !== undefined) room.said.push(piece.said);
        packets.push(packet);
        this.markBegan(id);
        room.bytes += packet.length;
        const take = Math.min(UNIT_SAMPLES, piece.samples - piece.at * UNIT_SAMPLES);
        samples += take;
        this.outgoingSamples -= take;
        piece.at += 1;
        if (piece.at < piece.packets.length) continue;
      }
      this.outgoing.shift();
      if (piece.failed !== undefined) failed = piece.failed;
      if (piece.last) {
        last = true;
        break;
      }
    }
    if (last) this.dropped.delete(id);
    return { id, samples, last, ...(failed === undefined ? {} : { failed }) };
  }
}

/** A short code for why something failed: the engine's own code when it has one, else the error's name. Never its message, which may hold words. */
const codeOf = (error: unknown): string => {
  if (error instanceof VoiceEngineError) return error.code;
  return error instanceof Error ? error.name : 'unknown';
};

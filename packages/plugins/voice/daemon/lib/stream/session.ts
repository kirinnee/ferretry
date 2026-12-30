import type { SocketEnded, SocketFrame, SocketHandler } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  PAUSE_STYLES,
  defaultPauseStyle,
  SILENT_PHONE_MS,
  STREAM_CLOSES,
  STREAM_MAX_MS,
  StreamProtocolError,
  type StreamStart,
  StreamStartSchema,
  TICK_MS,
  TURN_MAX_MS,
  UNIT_SAMPLES,
  UNIT_MS,
  type TurnOutcome,
  UnitAssembler,
  CLASS_UNIT_SIZES,
  backlogLimitBytesOf,
  uplinkUnitBytesOf,
  WORDS_MAX_CHARS,
  VoiceEngineError,
  type VoiceSpan,
  type VoiceTurn,
  decodeSpeakerFrame,
  decodeUplinkUnit,
  isStopWordOnly,
  loneWords,
  SPEAKER_DROP_CODES,
  SPEED_CODES,
  speedAsked,
} from '../../../contract/index.ts';
import { Announcer } from './announce.ts';
import { type ReplyKeywords, openKeywords } from './keyword-spotter.ts';
import { onClaimFrame } from './claim.ts';
import { Deliverer, type TurnMarks } from './deliver.ts';
import { decodeWithin } from './decode-within.ts';
import { dictationDone, isDictation, LONG_QUIET, longQuiets } from './dictate.ts';
import { Corrector } from './correct.ts';
import { KeptOffer } from './kept.ts';
import { LoneTurns } from './lone-turns.ts';
import { logCallCounts, logStreamEnd } from './end-log.ts';
import { CLOSE_FOR, codeOf, ownWords, sentenceOf } from './refusals.ts';
import { ReplyOut } from './reply-out.ts';
import { SHORT_HOLD } from '../speaker/held-short.ts';
import { SpeakerGate } from './speaker-gate.ts';
import { type Phase, snapshotOf, stateOf } from './snapshot.ts';
import { HeldWords, TURN_MAX_SAMPLES, startsAfter } from './turn-end.ts';
import { followTail } from './tail-speak.ts';
import type { StreamCodec } from './opus.ts';
import { PartedTurn } from './parted-turn.ts';
import type { StreamParts } from './parts.ts';
import { CaptureClock, saidOverReply } from './capture.ts';
import { LEAD_IN, SampleBuffer, SECOND } from './samples.ts';
import { Uplink } from './uplink.ts';
import { MAX_BUFFERED, NonceLedger, type PendingWords, UplinkRate, newWords, packUnit } from './units.ts';

export type { StreamParts } from './parts.ts';

/** Audio the engine may owe a stream before the turn fails out loud (design §3.1): a turn this late is sent late, never lost. */
const BEHIND = 20 * SECOND;
/** Past this much unchecked sound, or a final decode this long, an open turn is "behind": a page that asked is told, so it can say so. */
const BEHIND_MARK = 2 * SECOND;
const BEHIND_MARK_MS = 2_000;
/** Audio that arrives while no turn is open is kept this long, so a late speech start is not clipped. */
const IDLE_KEEP = Math.round(1.5 * SECOND);
const NO_START_MS = 5_000;
const OVERLOAD_AFTER = 3;
/** The most audio ever held: a whole turn plus the most it may be behind; a stuck engine call cannot grow it further. */
const SAMPLES_CAP = Math.round((TURN_MAX_MS / 1000) * SECOND) + BEHIND;
/** How long a close waits for the last unit of a call to go out. */
const LAST_WORD_MS = 1_000;
/** A dictation is ONE take whose whole text is the last unit; on a bad line it is worth more waiting than a call's last word. */
const LAST_WORD_DICTATION_MS = 5_000;

/**
 * One open voice stream: audio in, snapshots out, and the machine deciding when a turn ends and whether to send it.
 * A send needs an echo of a nonce issued AFTER the pause (O1). Gate rechecks `voice.use`; chat also watches `fleet.use`.
 */
export class VoiceStream implements SocketHandler {
  /** Cuts the uplink into this class's units; known once the start record has named the class. */
  private assembler: UnitAssembler | undefined;
  private codec: StreamCodec | undefined;
  private readonly samples = new SampleBuffer();
  /** Uplink units waiting for their sound to be decoded in the voice host; it also holds the mute and the count. */
  private readonly uplink = new Uplink({
    codec: () => this.codec,
    stopped: () => this.ended,
    failed: () => this.refuse('codec_failed'),
    ended: () => this.endWith(STREAM_CLOSES.ended),
    samples: this.samples,
    cap: SAMPLES_CAP,
    heard: (samples, captured) => this.keywords?.onUnit(samples, captured),
  });
  /** Hears the uplink for a stop word while the reply plays; `undefined` until opened, and with none. */
  private keywords: ReplyKeywords | undefined;
  private readonly cancels: (() => void)[] = [];
  private readonly nonces = new NonceLedger();
  private readonly rate = new UplinkRate();
  private readonly deliverer: Deliverer;
  private readonly keptOffer = new KeptOffer();
  private readonly replyOut: ReplyOut;
  private readonly announcer: Announcer;
  private readonly speaker: SpeakerGate;
  private readonly fixer = new Corrector({ parts: () => this.parts, ferretId: () => this.ferretId });

  private start: StreamStart | undefined;
  private releaseFerret: (() => void) | undefined;
  private ferretId: string | undefined;
  private phase: Phase = 'loading';
  private ended = false;
  private stepping = false;
  /** How many uplink units an idle pass has looked at (never advanced while a turn is open); the count received is `uplink.unitsIn`. */
  private unitsScanned = 0;
  private fatal: { code: string; message: string } | undefined;
  private openedAt = 0;
  private lastUnitAt = 0;

  private turn = 0;
  private turnStart = 0;
  private lastSpeechEnd = 0;
  private seenLength = 0;
  /** The engine's stream for this turn, opened with its first audio: the words come out of it as they are spoken. */
  private opened: Promise<VoiceTurn> | undefined;
  /** Where the audio the stream has not been given starts. */
  private pushedTo = 0;
  /** The quiet that ends a turn (the style's `done`) and the longer wait an unfinished sentence gets (its `hold`). */
  private doneSamples = 0;
  private holdSamples = 0;
  /** Words that read as unfinished, waiting for the person to carry on (chat only). */
  private readonly held = new HeldWords(() => this.deliverer.sendNow.vouched.has(this.turn));
  /** Judges a turn that is only a noise ("um", a nod to a ferret that works): held or unsent. */
  private readonly lone: LoneTurns;
  /** While such a turn is judged: whether "It's me" was tapped meanwhile (its drop of the held words waits until the turn has gone its way). */
  private judging: { tapped: boolean } | undefined;
  private words: PendingWords | undefined;
  private last: TurnOutcome | undefined;
  /** Numbers about the turn that just ended (how long after the reply, what the lock heard): the log line of a refusal carries them. */
  private refusal: Record<string, string | number | boolean> = {};
  /** The turn that is open began while the reply was playing: a backchannel in it ("mm-hm") is not a message. */
  private overReply = false;
  /**
   * The uplink unit (on the phone's capture clock) in which the speech of the newest turn began: the page decides from it, and
   * from when its own player first sounded, whether that turn was said over the reply (review 3358 fix2, 1).
   */
  private turnBegan: number | undefined;
  /** When the phone captured each unit, on the stream clock: what places a speech onset against the reply's sound. */
  private readonly capture = new CaptureClock();
  private failures = 0;
  /**
   * A turn was given up in the middle of a sentence: what is left of that sentence is never a turn of its own (it would be sent
   * without its beginning). Voice is passed over until a real pause (`doneSamples`) or a mute.
   */
  private headless = false;
  /** The uplink's mute count when the open turn was last looked at: a mute since then ended the sentence, so nothing is skipped after it. */
  private mutesSeen = 0;
  /** When the open turn's final decode began (the stream's clock), while it runs. */
  private finalSince: number | undefined;

  constructor(private readonly parts: StreamParts) {
    this.replyOut = new ReplyOut({
      reply: parts.reply,
      clock: parts.clock,
      streamId: parts.streamId,
      log: parts.log,
      ended: () => this.ended,
      slowClass: () => this.start?.class === 'a',
      noteSoon: (ms, voiced) => this.deliverer.cut(ms, voiced),
      pauseMs: () => (this.doneSamples / SECOND) * 1000,
      encode: async samples => {
        const codec = this.codec;
        if (codec === undefined) throw new Error('no codec');
        return await codec.encode(samples);
      },
      backlogBytes: () => this.parts.downstream.bufferedBytes(),
      backlogLimitBytes: () => (this.start === undefined ? 0 : backlogLimitBytesOf(this.start.class)),
      areaBytes: () => CLASS_UNIT_SIZES[this.start?.class ?? 'clean'].downOpusBytes,
      // The first sound after a silence goes down at once, not at the next tick (reply-out.ts); the tick goes on as ever.
      soundReady: () => {
        if (this.start === undefined) return;
        this.emit();
        this.sendAhead();
      },
    });
    this.lone = new LoneTurns({
      part: parts.shortWords,
      streamId: parts.streamId,
      ferretId: () => this.ferretId,
      log: parts.log,
    });
    this.announcer = new Announcer(parts.announced);
    this.deliverer = new Deliverer({
      parts,
      announcer: this.announcer,
      out: this.replyOut,
      ended: () => this.ended,
      ferretId: () => this.ferretId,
      idle: () => this.phase === 'idle' && !this.held.active,
      refuse: code => this.refuse(code),
      settle: outcome => this.settle(outcome),
    });
    this.speaker = new SpeakerGate(parts, text => this.replyOut.sayOwn(text), this.deliverer.alone.now);
  }

  async open(): Promise<void> {
    const now = this.parts.clock.nowMs();
    this.openedAt = now;
    this.lastUnitAt = now;
    this.cancels.push(this.parts.clock.every(milliseconds(TICK_MS), () => this.guarded(() => this.tick())));
    this.cancels.push(this.parts.clock.after(milliseconds(STREAM_MAX_MS), () => this.endWith(STREAM_CLOSES.ended)));
    // The start record decides the downlink unit size; nothing is sent before it arrives.
  }

  fromClient(frame: SocketFrame): void {
    if (this.ended) return;
    try {
      if (typeof frame === 'string') this.onText(frame);
      else this.onBytes(frame);
    } catch (error) {
      if (error instanceof StreamProtocolError) this.endWith(STREAM_CLOSES.protocol);
      else throw error;
    }
  }

  close(ended?: SocketEnded): void {
    // 1005 is "no status was given": the peer went without saying why.
    this.finish(ended?.code ?? 1005);
  }

  grantsChanged(): void {
    if (this.ended || this.start?.purpose !== 'chat') return;
    try {
      if (this.parts.mayChat()) return;
    } catch {
      /* An unanswerable grant closes the chat too. */
    }
    this.refuse('fleet_not_granted');
  }

  // ─── uplink ────────────────────────────────────────────────────────────────────────────────────────────────────

  private onText(text: string): void {
    if (this.start !== undefined) {
      const answer = decodeSpeakerFrame(text);
      if (answer !== undefined) {
        const relearn = this.speaker.answer(answer, this.samples);
        if (relearn && this.judging !== undefined) this.judging.tapped = true;
        else if (relearn) this.expireShort(false);
        return;
      }
      if (onClaimFrame(text, this.speaker, this.deliverer, this.turn)) return;
      // One line to speak. A device that did not ask for the reply voice has no business sending one: that is a protocol error.
      if (this.start.reply === undefined) throw new StreamProtocolError('this stream did not ask for the reply voice');
      this.replyOut.onFrame(text);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new StreamProtocolError('the start record is not JSON');
    }
    const start = StreamStartSchema.safeParse(parsed);
    if (!start.success) throw new StreamProtocolError('the start record is not one the stream defines');
    this.start = start.data;
    // Before anything loads: a press lets voice try again that was kept off for lack of memory.
    this.parts.onStart?.(start.data);
    this.speaker.begin(start.data);
    this.assembler = new UnitAssembler(uplinkUnitBytesOf(start.data.class));
    this.codec = this.parts.codecs.open(start.data.class);
    const pause = PAUSE_STYLES[start.data.style ?? defaultPauseStyle(start.data.purpose)];
    this.doneSamples = Math.round((pause.done / 1000) * SECOND);
    this.holdSamples = Math.round((pause.hold / 1000) * SECOND);
    if (start.data.reply !== undefined) this.replyOut.begin(start.data.reply === 'machine_anyway');
    // The first snapshot a client reads: it carries the first nonce, and says what the machine is doing from here on.
    this.emit();
    if (start.data.purpose === 'chat') {
      if (this.parts.send === undefined) {
        this.refuse('voice_unavailable');
        return;
      }
      if (!this.parts.mayChat()) {
        this.refuse('fleet_not_granted');
        return;
      }
      const { ferretId, session } = start.data;
      this.guarded(async () => await this.beginChat(ferretId, session));
      return;
    }
    this.begin(start.data.purpose);
  }

  /** A chat stream is for ONE ferret: its id (an id and its callsign are the same ferret) is the one claimed. */
  private async beginChat(reference: string, session: string | undefined): Promise<void> {
    let id: string | undefined;
    try {
      id = await this.parts.resolveFerret(reference);
    } catch {
      id = undefined;
    }
    if (this.ended) return;
    if (id === undefined) return this.refuse('ferret_unknown');
    this.releaseFerret = this.parts.claimFerret(id);
    if (this.releaseFerret === undefined) return this.refuse('voice_busy');
    this.ferretId = id;
    this.begin('chat');
    this.speaker.probe();
    const stopTail = followTail(this.parts, this.start, id, this.replyOut);
    if (stopTail !== undefined) this.cancels.push(stopTail);
    this.announcer.begin(id, session);
  }

  private begin(purpose: string): void {
    const { log, streamId } = this.parts;
    log.info('voice.stream.start', { purpose, class: this.start?.class ?? 'unknown', stream: streamId });
    this.guarded(async () => await this.warmUp());
  }

  private onBytes(frame: Exclude<SocketFrame, string>): void {
    if (this.start === undefined) throw new StreamProtocolError('the start record comes first');
    const bytes =
      frame instanceof ArrayBuffer
        ? new Uint8Array(frame)
        : new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
    for (const unit of this.assembler?.push(bytes) ?? []) {
      if (this.ended) return;
      this.onUnit(unit);
    }
  }

  private onUnit(bytes: Uint8Array): void {
    const start = this.start;
    if (start === undefined) throw new StreamProtocolError('the start record comes first');
    const now = this.parts.clock.nowMs();
    const unit = decodeUplinkUnit(start.class, bytes);
    if (!this.rate.admit(now, unit.preRoll === true)) {
      this.endWith(STREAM_CLOSES.tooFast);
      return;
    }
    this.lastUnitAt = now;
    if (unit.echo !== undefined) this.nonces.echo(unit.echo);
    // An `end` waits in the uplink behind the audio sent before it (see {@link Uplink}); it ends the stream when its turn comes,
    // unless the peer's close (which the phone sends right after it) finishes the stream first.
    if (unit.control !== 'end' && unit.packet.length === 0)
      throw new StreamProtocolError('an uplink unit holds no sound');
    this.uplink.push(unit, this.capture.arrive(now, unit.heard === true));
  }

  // ─── the loop ──────────────────────────────────────────────────────────────────────────────────────────────────

  private tick(): void {
    this.grantsChanged(); // Bound missed notifications to one loop period; failed reads close too.
    if (this.ended) return;
    const now = this.parts.clock.nowMs();
    if (this.start === undefined && now - this.openedAt > NO_START_MS) {
      this.endWith(STREAM_CLOSES.protocol);
      return;
    }
    if (this.start !== undefined && now - this.lastUnitAt > SILENT_PHONE_MS) {
      this.endWith(STREAM_CLOSES.silentPhone);
      return;
    }
    if (this.start !== undefined) {
      this.emit();
      this.sendAhead();
    }
    // The unit just sent was the last one a dictation has to say: its words are all down (or it has none), so it ends itself.
    if (dictationDone(this.start, this.last, this.words)) this.endWith(STREAM_CLOSES.ended, true);
    if (!this.ended && this.phase !== 'loading') this.guarded(async () => await this.step());
  }

  private async warmUp(): Promise<void> {
    try {
      // One half second of silence loads the models now, so the first word is not what pays for the load.
      await this.call(() => this.parts.engine.detectSpeech(new Float32Array(SECOND / 2)));
      if (this.ended) return;
      this.phase = 'idle';
    } catch (error) {
      this.refuse(codeOf(error), ownWords(error));
      return;
    }
    this.keywords = await openKeywords(this.parts.spotter, {
      ...this.parts,
      capture: this.capture,
      replyOut: this.replyOut,
      ended: () => this.ended,
      phase: () => this.phase,
      turn: () => this.turn,
      began: () => (this.overReply ? this.turnBegan : undefined),
      speakerLocked: () => this.speaker.locked,
      vouches: (onsetUnit, endUnit) => this.speaker.spotted(this.spotSpan(onsetUnit, endUnit)),
      speechEnd: () => this.samples.unitAt(Math.max(0, this.lastSpeechEnd + LEAD_IN - 1)),
      keyword: (words, onsetUnit) => this.keyword(words, onsetUnit),
    });
  }

  private async step(): Promise<void> {
    if (this.stepping) return;
    this.stepping = true;
    const mutedBefore = this.uplink.muted;
    try {
      // Muting ends an open utterance; audio buffered before the mute is looked at before it is acknowledged.
      if (this.phase === 'hearing') await this.hear(this.uplink.muted);
      else if (this.phase === 'idle') {
        this.speaker.join();
        // A mute ends the sentence being skipped, once the sound before it has been looked at (the first words after it are whole).
        if (this.headless && this.uplink.muted && this.samples.length <= this.seenLength) this.headless = false;
        const holdMs = (this.holdSamples / SECOND) * 1000;
        // The hold runs on the phone's sound: never cut short by a late phone, never stretched past the machine's clock by a trickle.
        const nowMs = this.parts.clock.nowMs();
        const heardMs = this.held.clock(this.capture.through() ?? nowMs, nowMs);
        if (this.held.due(heardMs, holdMs, this.uplink.muted)) {
          // Audio here that began before the deadline (or mute) is the rest of the sentence: scan it first. Settled is read BEFORE the scan.
          const settled = this.held.settled(heardMs, holdMs, this.uplink.muted);
          const late = this.samples.length > this.seenLength && (await this.scanIdle(this.held.deadline(holdMs)));
          if (this.phase === 'idle' && (late || settled)) await this.sendHeld();
        } else if (this.uplink.muted && this.samples.length <= this.seenLength) this.unitsScanned = this.uplink.unitsIn;
        else await this.scanIdle();
        // A dictation that was already muted when this pass began has had everything it sent looked at: no voice means no words.
        if (this.phase === 'idle' && mutedBefore && isDictation(this.start) && this.last === undefined)
          this.settle({ turn: this.turn, outcome: 'dropped', code: 'no_words' });
      }
    } catch (error) {
      this.failTurn(codeOf(error), { words: ownWords(error) });
    } finally {
      this.stepping = false;
    }
  }

  /** An idle pass: what arrived before it read the buffer is seen (an opened turn's outcome is its acknowledgment). */
  private async scanIdle(deadlineMs?: number): Promise<boolean> {
    const mark = this.uplink.unitsIn;
    const late = await this.listen(deadlineMs);
    if (this.phase === 'idle' && !late) this.unitsScanned = mark;
    return late;
  }

  /** No turn is open: look at what has arrived for a voice. `true`: a voice began after the held words' `deadlineMs`, so no turn is opened (they go first). */
  private async listen(deadlineMs?: number): Promise<boolean> {
    let at = this.samples.length;
    if (at < SECOND / 4) return false;
    let spans: readonly VoiceSpan[] = await this.call(() => this.parts.engine.detectSpeech(this.samples.slice(0, at)));
    if (this.headless) {
      // The rest of a sentence whose beginning was given up is passed over, never a turn of its own: up to the first real pause (or a
      // mute) in what was looked at. What follows that pause is a new sentence and is looked at now, whole.
      const resume = this.sentenceEnd(spans, at);
      if (resume === undefined) {
        const end = spans[spans.length - 1]?.end ?? 0;
        this.samples.dropBefore(end);
        this.seenLength = at - end;
        return false;
      }
      this.headless = false;
      this.samples.dropBefore(resume);
      spans = spans
        .filter(span => span.end > resume)
        .map(span => ({ start: Math.max(0, span.start - resume), end: span.end - resume }));
      at = Math.max(0, at - resume);
    }
    const first = spans[0];
    // Sound was dropped at the cap while nothing was looked at (`hole`). A voice that begins at or after it is whole. One that begins before
    // it would be sent with a hole after it, so it is given up out loud and the rest of that sentence is skipped. (Silence that waited,
    // however long, is nothing: no voice, no turn.)
    const hole = this.samples.holeAt();
    if (first !== undefined && hole !== undefined) {
      if (first.start - LEAD_IN >= hole) this.samples.clearHole();
      else {
        this.turn += 1;
        this.failTurn('engine_behind', { through: at, skip: true });
        return false;
      }
    }
    // Only the scanned prefix `[0, at)` may be trimmed; what arrived during the pass is unseen, and seenLength moves down with the cut.
    const cut = first === undefined ? Math.min(at, Math.max(0, this.samples.length - IDLE_KEEP)) : 0;
    if (cut > 0) this.samples.dropBefore(cut);
    this.seenLength = at - cut;
    if (first === undefined) return false;
    // The onset on the phone's capture clock (`capture.ts`): a slow scan or muted units cannot move it against the held deadline.
    const began = this.samples.unitAt(first.start);
    const onsetMs = began === undefined ? undefined : this.capture.at(began);
    if (onsetMs !== undefined && startsAfter(onsetMs, deadlineMs)) return true;
    this.turn += 1;
    this.mutesSeen = this.uplink.mutes;
    // Whether the reply was being heard when the person STARTED speaking: placed by that same capture time, so a stalled or
    // always-slow uplink cannot move a "yes" said before the reply inside it.
    const timeline = this.start?.timeline === 1;
    this.overReply = saidOverReply(began, this.capture, timeline, at => this.replyOut.playingAt(at));
    this.turnBegan = began === undefined ? undefined : Math.floor(began);
    this.turnStart = Math.max(0, first.start - LEAD_IN);
    this.lastSpeechEnd = spans[spans.length - 1]?.end ?? first.end;
    this.pushedTo = this.turnStart;
    // "Near the reply" is read from the page's own marks when it sends them (the echo guard reads them the same way), else projected.
    const nearFrom =
      timeline && began !== undefined
        ? (offsetMs: number) => this.capture.heardNear(began + offsetMs / UNIT_MS)
        : this.replyOut.nearFrom(onsetMs);
    this.speaker.openTurn(this.turn, this.overReply, first.start, nearFrom);
    this.words = undefined;
    this.last = undefined;
    this.phase = 'hearing';
    return false;
  }

  /**
   * Where the sentence being skipped (`headless`) ends, as an index in the buffer: at a gap a mute left (what follows it is a new
   * sentence), or after the first pause of `doneSamples` between two stretches of voice, or after the voice at the end of what was
   * looked at when the pause has already run. `undefined`: the person is still in that sentence.
   */
  private sentenceEnd(spans: readonly VoiceSpan[], at: number): number | undefined {
    const gap = this.samples.lastGap();
    if (gap !== undefined) return gap;
    let previous = 0;
    for (const span of spans) {
      if (span.start - previous >= this.doneSamples) return previous;
      previous = span.end;
    }
    if (at - previous >= this.doneSamples || (this.uplink.muted && this.samples.length <= at)) return previous;
    return undefined;
  }

  /** Sound was dropped at the cap after the open turn began: the turn would be sent with a hole in it. */
  private spansHole(): boolean {
    const hole = this.samples.holeAt();
    return hole !== undefined && hole > this.turnStart;
  }

  /** A turn is open: find the end of the voice, and give the turn's stream the audio as it comes, so its words show while the person speaks. */
  private async hear(muted = false): Promise<void> {
    const at = this.samples.length;
    const mutes = this.uplink.mutes;
    if (this.spansHole() || at - this.seenLength > BEHIND) return this.failTurn('engine_behind');
    const from = Math.max(this.turnStart, Math.min(this.seenLength - SECOND, at - (this.doneSamples + SECOND))); // the pause + 1 s, back to the last point scanned: no unscanned gap
    const spans = await this.call(() => this.parts.engine.detectSpeech(this.samples.slice(from, at)));
    // Sound was dropped at the cap while the engine held this call: the turn would go with a hole in it.
    if (this.spansHole()) return this.failTurn('engine_behind');
    this.seenLength = at;
    this.mutesSeen = mutes;
    const last = spans[spans.length - 1];
    const spoken = last === undefined ? this.lastSpeechEnd : Math.max(this.lastSpeechEnd, from + last.end);
    this.lastSpeechEnd = this.speaker.limit(spoken, this.turnStart);
    if (isDictation(this.start))
      for (const quiet of longQuiets(
        spans.map(span => ({ start: from + span.start, end: from + span.end })),
        this.pushedTo,
      )) {
        await this.handOn(quiet.from);
        await this.endPart();
        this.pushedTo = quiet.to;
      }
    const silence = at - this.lastSpeechEnd;
    const length = at - this.turnStart;
    // A dictation is ONE take: a pause is part of it, and only Stop (the mute) or the cap ends it.
    const capped = length >= TURN_MAX_SAMPLES;
    if (muted || (!isDictation(this.start) && silence >= this.doneSamples) || capped) {
      await this.finishTurn(Math.min(at, this.lastSpeechEnd + LEAD_IN), { muted, capped });
      return;
    }
    // Only the voice and a short margin after it are given to the stream: the quiet that follows (up to the whole pause, before the
    // voice is known to be over) is held back, because Google's engine writes words into silence it is given. If the voice comes
    // back, the held audio goes in front of it, in order.
    await this.handOn(Math.min(at, this.lastSpeechEnd + LEAD_IN));
    // What was said is decoded while the person is quiet, not only once they go on or press Stop.
    if (isDictation(this.start) && silence > LONG_QUIET) await this.endPart();
  }

  /** A dictation's long quiet: the engine is not given it, it ends the part it hears. */
  private async endPart(): Promise<void> {
    const turn = await this.opened;
    if (turn instanceof PartedTurn) await turn.quiet();
  }

  /** Gives the turn's stream the audio up to `upTo`, and shows the words it answers. */
  private async handOn(upTo: number): Promise<void> {
    if (upTo <= this.pushedTo) return;
    const piece = this.speaker.feed(this.samples.slice(this.pushedTo, upTo));
    const stream = await this.stream();
    const heard = await stream.push(piece);
    this.speaker.heard(heard, stream.decoded);
    this.pushedTo = upTo;
    if (this.phase === 'hearing' && heard !== undefined)
      this.setWords(this.fixer.fix(this.keywords?.withKeyword(heard) ?? heard), false);
  }

  /** This turn's stream, opened at the first audio (it may wait for another chat's turn to end: the engine holds one at a time). */
  private stream(): Promise<VoiceTurn> {
    const open = (): Promise<VoiceTurn> => this.call(() => this.parts.engine.openTurn());
    this.opened ??= isDictation(this.start) ? Promise.resolve(new PartedTurn(open)) : open();
    return this.opened;
  }

  /** Gives the turn up: its stream is freed for the next turn at once, whatever it was doing. */
  private dropStream(): void {
    this.speaker.cancelTurn();
    const opened = this.opened;
    this.opened = undefined;
    void opened?.then(
      turn => turn.cancel(),
      () => undefined,
    );
  }

  private async finishTurn(cut: number, ending: { readonly muted: boolean; readonly capped: boolean }): Promise<void> {
    this.refusal = {}; // the numbers of a turn belong to it alone: a held or no-words turn never carries the last one's
    this.phase = 'working';
    // The end of speech on the phone's capture clock (before the cut moves the buffer): the hold is measured from when they stopped.
    const endedUnit = this.samples.unitAt(Math.max(0, this.lastSpeechEnd - 1));
    const speechEndMs = (endedUnit === undefined ? undefined : this.capture.at(endedUnit)) ?? this.parts.clock.nowMs();
    const turn = this.turn;
    this.keywords?.turnEnded(turn, this.samples.unitAt(Math.max(0, cut - 1)));
    // What the stream has not heard yet (the audio up to the cut), then the end of the turn.
    const audio = this.samples.slice(this.pushedTo, cut);
    const heardLength = Math.max(this.pushedTo, cut) - this.turnStart;
    this.samples.dropBefore(this.speaker.dropPoint(cut, this.pushedTo));
    this.seenLength = 0;
    const [flushStartMs, heardMs] = [this.parts.clock.nowMs(), this.capture.through()];
    this.finalSince = flushStartMs;
    const [heard] = await Promise.all([
      decodeWithin(
        this.parts.clock,
        () => this.stream(),
        () => this.dropStream(),
        audio,
        heardLength,
      ),
      this.speaker.embedRest(audio),
    ]);
    this.finalSince = undefined;
    const marks = { speechEndMs, heardMs: heardMs ?? flushStartMs, flushStartMs, flushEndMs: this.parts.clock.nowMs() };
    // A phone that died or pressed End during the decode must not send.
    if (this.ended) return;
    // Only the caller's words (another voice in the same turn is cut by its word times); noise written as punctuation is not words.
    const mine = this.speaker.mine(heard).trim();
    this.deliverer.sendNow.vouch(turn, this.speaker.vouchesStop()); // before `judge` clears the reading: only a vouched stop is sent as a send-now
    const text = this.fixer.final(this.keywords?.withKeyword(mine, true) ?? mine, turn).slice(0, WORDS_MAX_CHARS);
    if (!/[\p{L}\p{N}]/u.test(text)) return this.settle({ turn, outcome: 'dropped', code: 'no_words' });
    // Over the reply, "mm-hm", a bare "Stop." (the cut itself) and the reply's own words coming back are no message; once it is over, sent.
    const onset = this.turnBegan === undefined ? undefined : this.capture.at(this.turnBegan);
    // How near the reply the turn began: from the page's own marks when it sends them, so sound the phone lost cannot move it.
    const marked = this.start?.timeline === 1 && this.turnBegan !== undefined;
    const near = marked ? this.capture.heardNear(this.turnBegan ?? 0) : undefined;
    const since = marked ? this.capture.sinceHeardEndMs(this.turnBegan ?? 0) : this.replyOut.sinceEndMs(onset);
    this.refusal = { ...(since === undefined ? {} : { sinceReplyEndMs: Math.round(since) }), ...this.speaker.facts() };
    const drop = this.replyOut.dropOver(
      {
        text,
        purpose: this.start?.purpose,
        over: this.overReply,
        onset,
        turn,
        ...(near === undefined ? {} : { near }),
        detail: this.refusal,
      },
      this.fixer.fix(heard.text.trim()).slice(0, WORDS_MAX_CHARS),
    );
    if (drop === 'stop_word') this.setWords(text, true); // the page judges the person's "Stop." on these FINAL words (`bareStopped`)
    const spot = this.keywords?.usedFor(turn); // a stop only the spotter heard must be vouched by the window that covers it
    const callers =
      drop === 'stop_word' && this.speaker.callersStop(spot && this.spotSpan(spot.onsetUnit, spot.endUnit)); // only the caller's stop (the lock vouches) drops held short words
    if (drop === 'stop_word') this.deliverer.bareStopped(turn, callers && !this.replyOut.sameStop);
    if (callers && this.held.short) this.expireShort(false);
    if (drop === 'echo') {
      // The reply's own words, or the person answering with them: kept for one press unless the lock heard only another voice.
      const claimable = this.speaker.keepEchoed(turn, text);
      if (claimable) this.setWords(text, true);
      return this.settle({ turn, outcome: 'dropped', code: drop, ...(claimable ? { claimable: true as const } : {}) });
    }
    if (drop !== undefined) return this.settle({ turn, outcome: 'dropped', code: drop });
    // Another voice (a second person, a video in the room) is not this person's turn: its words stay visible, greyed, never sent, kept or joined. A too-short turn that scores as the caller's (`SHORT_HOLD`) is held below, nothing sent. A dropped turn with the caller's own stop word stops the ferret's work once (`bareStopped`).
    const other = this.speaker.judge(
      speechEndMs,
      text,
      this.start?.purpose === 'chat' && this.held.shortRoom(this.held.join(text), heardLength, ending),
      () => this.deliverer.bareStopped(turn, true),
    );
    if (other !== undefined && other !== SHORT_HOLD) {
      this.setWords(text, true);
      return this.settle({ turn, outcome: 'dropped', code: other });
    }
    // "Speak faster.", or "Faster." over the reply, is a wish about the voice, no message: the page changes the speed, with its own rights. After words that wait it is their end.
    const pace = this.start?.purpose === 'chat' && !this.held.active ? speedAsked(text, this.overReply) : undefined;
    if (pace !== undefined) return this.settle({ turn, outcome: 'dropped', code: SPEED_CODES[pace] });
    if (this.held.short && isStopWordOnly(text)) this.expireShort(false); // a bare stop the lock let through is never held or joined: the held words are dropped first
    const words = this.held.join(text); // held words are the start of this one: "Our budget for dinner is" + "thirty dollars" is one message
    // Only a noise, after nothing or after another noise (what carries on an unfinished sentence is part of it).
    const chat = this.start?.purpose === 'chat';
    // A turn the lock holds waits anyway: only a cut-off letter, which joins nothing, is judged for it.
    const alone =
      chat &&
      (other === SHORT_HOLD ? !this.held.active && loneWords(text) === 'letter' : !this.held.active || this.held.short);
    const verdict = alone ? this.lone.judge({ turn, text, joined: words }) : undefined;
    let lone: Awaited<typeof verdict>;
    let tapped = false;
    if (verdict instanceof Promise) {
      ({ lone, tapped } = await this.reserved(turn, words, other === SHORT_HOLD, verdict));
      if (this.ended) return;
    } else lone = verdict;
    if (lone === 'drop') {
      // Kept for "That was me", with the lock's evidence when the lock was holding this very turn.
      if (other === SHORT_HOLD) this.speaker.expireHold(turn, text);
      else this.speaker.keepUnsent(turn, text);
      this.setWords(text, true);
      this.settle({ turn, outcome: 'dropped', code: SPEAKER_DROP_CODES.unsure });
      if (tapped) {
        this.emit(() => undefined); // this turn's outcome goes down before the held words' own
        this.expireShort(false);
      }
      return;
    }
    const roomy = this.held.room(words, heardLength, ending);
    const unfinished = chat && lone !== 'send' && this.held.holds(words, heardLength, ending);
    if (other === SHORT_HOLD || lone === 'hold' || unfinished) {
      // Unfinished (or too short to tell): keep listening instead of sending half a sentence. No outcome is settled: the turn is not over.
      this.held.hold(
        words,
        turn,
        speechEndMs,
        heardLength,
        marks.flushStartMs - marks.heardMs,
        other === SHORT_HOLD || lone === 'hold',
        onset,
      );
      this.parts.log.info('voice.stream.held', { stream: this.parts.streamId, turn });
      this.setWords(words, false);
      this.opened = undefined;
      this.failures = 0;
      this.phase = 'idle';
      // A chain of noises that has no room left, or a mute, waits for nothing more: unsent at once, never sent for being long.
      if (lone === 'hold' && !roomy) this.expireShort(true);
      else if (tapped) this.expireShort(false);
      return;
    }
    return this.sendWords(words, turn, marks);
  }

  /** Waits (half a second at most) for what to do with a nod or a letter. Until then its words are kept if the stream ends. */
  private async reserved<T>(
    turn: number,
    words: string,
    short: boolean,
    verdict: Promise<T>,
  ): Promise<{ lone: T; tapped: boolean }> {
    const release = this.held.reserve(words, turn, short);
    const judging = { tapped: false };
    this.judging = judging;
    try {
      return { lone: await verdict, tapped: judging.tapped };
    } finally {
      this.judging = undefined;
      if (!this.ended) release();
    }
  }

  private async sendHeld(): Promise<void> {
    const held = this.held.waiting();
    if (held === undefined) return;
    if (held.short) return this.expireShort(true); // too short to tell, and nothing followed: never sent from here
    this.phase = 'working';
    await this.sendWords(held.text, held.turn, undefined, { at: held.began });
  }

  /**
   * Held words (a short turn the lock could not judge; at "It's me" an unfinished sentence too) that nothing carried stay UNSENT and
   * visible, one greyed message with its reason, claimable with "That was me". `over`: the wait ran out, an ordinary dropped turn;
   * else a bare stop or the tap came first and must not be disturbed (no outcome of its own turn), so the drop is only said in a unit.
   */
  private expireShort(over: boolean): void {
    const held = this.held.take();
    if (held === undefined) return;
    this.speaker.expireHold(held.turn, held.text);
    // `held.text` is already repaired (the context terms and the glossary ran when the turn ended): display what the claim would send.
    this.words = newWords(this.words, held.turn, held.text, true);
    const outcome: TurnOutcome = { turn: held.turn, outcome: 'dropped', code: SPEAKER_DROP_CODES.unsure };
    if (over) {
      this.settle(outcome);
      return;
    }
    this.last = outcome;
    this.emit(() => undefined);
  }

  /** The tail of a turn: the final words go down AT ONCE (not on the next tick), the phone is proved alive by a nonce issued after the decode, then they are sent (or kept). */
  private async sendWords(
    text: string,
    turn: number,
    marks?: TurnMarks,
    onset?: { readonly at: number | undefined },
  ): Promise<void> {
    const pausedAfter = this.nonces.last;
    this.setWords(text, true, turn); // the turn these words belong to: a held turn goes after later ones
    const start = this.start;
    if (start === undefined || start.purpose === 'test' || start.purpose === 'dictate')
      return this.settle({ turn, outcome: 'heard' });
    // A bare stop with nothing to cut is the person stopping the ferret: it goes as stop and wait. Marked only now, when the words go: a held one is not over.
    const began =
      onset !== undefined ? onset.at : this.turnBegan === undefined ? undefined : this.capture.at(this.turnBegan); // a held turn is judged where ITS turn began
    if (this.replyOut.stopsIdle(text, start.purpose, began)) this.deliverer.bareStopped(turn, false, true);
    // Until the phone proves itself the words are still unsent: a close or End now keeps them (once, from `finish`).
    this.held.prove(text, turn);
    // The final words go down at once, with no reply sound: if that closes the stream (a backlog), the kept words above are what is left.
    this.emit(() => undefined);
    if (this.ended) return;
    const proved = await this.nonces.proof(pausedAfter, this.parts.clock);
    if (this.ended) return;
    const unsent = this.held.take();
    if (!proved) {
      this.parts.log.info('voice.stream.cancelled', { stream: this.parts.streamId, turn, code: 'phone_silent' });
      if (unsent !== undefined) this.deliverer.keep(unsent.text, unsent.turn);
      return this.settle({ turn, outcome: 'cancelled', code: 'phone_silent' });
    }
    await this.deliverer.deliver(text, turn, marks);
    this.emit(() => undefined); // the outcome goes down at once, not on the next tick: the page shows the words as sent
  }

  /** A load that was superseded (the engine unloaded while this stream waited) is asked again once. */
  private async call<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof VoiceEngineError && error.code === 'not_ready' && !this.ended) return await work();
      throw error;
    }
  }

  private settle(outcome: TurnOutcome): void {
    this.opened = undefined;
    this.finalSince = undefined;
    this.mutesSeen = this.uplink.mutes;
    this.last = outcome;
    this.failures = 0;
    this.phase = 'idle';
    this.deliverer.turnOver();
    const facts = this.refusal;
    this.refusal = {};
    if (outcome.outcome !== 'sent') this.deliverer.notSent(outcome, facts);
  }

  /**
   * `through`: the sound given up (default all of it). `skip`: the person is in the middle of the sentence that was given up, so the rest of
   * it is passed over until a pause (default: only a turn that was being heard). A FINAL decode that failed (phase `working`) was a turn that
   * had ended: the sound after it is a new sentence and stays.
   */
  private failTurn(
    code: string,
    options: { readonly through?: number; readonly skip?: boolean; readonly words?: string | undefined } = {},
  ): void {
    if (this.ended) return;
    // A engine that cannot load or has no memory ends the stream: every turn would fail the same way.
    if (code === 'voice_no_memory' || code === 'voice_not_ready' || code === 'engine_failed')
      return void this.refuse(code, options.words);
    // The discarded audio is over too. Not in `working`: the turn had ended at its cut (`finishTurn` told the spotter), and the sound
    // after it is kept for a new sentence, so its end is not this turn's.
    if (this.phase !== 'working')
      this.keywords?.turnEnded(this.turn, this.samples.unitAt(Math.max(0, this.samples.length - 1)));
    this.dropStream();
    this.failures += 1;
    this.words = undefined;
    // A mute since the turn was last looked at ended the sentence: what comes after it is a new one, kept whole and never skipped.
    const muted = this.uplink.mutes !== this.mutesSeen;
    const newSentence = muted && !this.uplink.muted ? this.samples.lastGap() : undefined;
    if (this.phase !== 'working') this.samples.dropBefore(options.through ?? newSentence ?? this.samples.length);
    this.headless = (options.skip ?? this.phase === 'hearing') && !muted;
    this.mutesSeen = this.uplink.mutes;
    this.finalSince = undefined;
    this.seenLength = 0;
    this.last = { turn: this.turn, outcome: 'failed', code };
    this.phase = 'idle';
    this.deliverer.turnOver();
    this.parts.log.info('voice.stream.turn_failed', { stream: this.parts.streamId, turn: this.turn, code });
    if (this.failures >= OVERLOAD_AFTER) this.refuse('engine_overloaded');
  }

  // ─── downlink ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** Where a stop the spotter heard lies in the open turn's audio (ms from its onset); `null` when the turn's onset is not known. */
  private spotSpan(onsetUnit: number, endUnit: number): { readonly startMs: number; readonly endMs: number } | null {
    const [began, unitMs] = [this.turnBegan, (UNIT_SAMPLES / SECOND) * 1000];
    return began === undefined ? null : { startMs: (onsetUnit - began) * unitMs, endMs: (endUnit - began) * unitMs };
  }

  /** The spotter heard a stop word: inside a turn it is that turn's words now; with none open it is a bare stop of its own. */
  private keyword(words: string, onsetUnit: number): void {
    const bare = this.phase === 'idle';
    if (bare) {
      this.turn += 1;
      this.turnBegan = Math.floor(onsetUnit);
      this.overReply = true;
      this.deliverer.bareStopped(this.turn, true, false, this.speaker.vouchesStop(true)); // under a lock the spotter fires only for a vouched stop
      this.settle({ turn: this.turn, outcome: 'dropped', code: 'stop_word' });
    }
    this.setWords(bare ? words : (this.keywords?.withKeyword(this.words?.text ?? '') ?? words), bare);
    this.emit(() => undefined);
  }

  private setWords(text: string, final: boolean, turn = this.turn): void {
    // Final and held words are already repaired; display exactly what is sent.
    this.words = newWords(this.words, turn, text, final);
  }

  /** An open turn is being decided late: more than 2 s of its sound is not looked at yet, or its final decode has run more than 2 s. */
  private isBehind(): boolean {
    if (this.phase === 'hearing') return this.samples.length - this.seenLength > BEHIND_MARK;
    if (this.phase === 'working')
      return this.finalSince !== undefined && this.parts.clock.nowMs() - this.finalSince > BEHIND_MARK_MS;
    return false;
  }

  /** The reply's finished sound goes down before its time, so a connection that stops for a moment is not heard (`SEND_AHEAD_MS`). */
  private sendAhead(): void {
    for (let left = this.replyOut.aheadUnits(); left > 0 && !this.ended; left -= 1) {
      const sound = this.replyOut.nextSound();
      if (sound === undefined) return;
      this.emit(() => sound);
    }
  }

  /** One unit: always parseable alone, always carrying a fresh nonce, with the next piece of the words that fits (`() => undefined`: no reply sound, a unit between ticks). */
  private emit(nextSound = () => this.replyOut.nextSound()): void {
    if (this.ended) return;
    // Not the last word: a full socket would swallow the one sentence that says why the call ends.
    if (this.fatal === undefined && this.parts.downstream.bufferedBytes() > MAX_BUFFERED) {
      this.endWith(STREAM_CLOSES.overloaded);
      return;
    }
    const nonce = this.parts.nonce();
    this.nonces.issue(nonce);
    const base = snapshotOf({
      state: stateOf(this.phase, this.uplink.muted),
      nonce,
      turn: this.turn,
      began: this.turnBegan,
      timeline: this.start?.timeline,
      behind: this.start?.behind === 1 && this.isBehind(),
      last: this.last,
      scanned: this.unitsScanned,
      speaker: this.deliverer.sendNow.interrupts.mark(this.speaker.key(this.turn), this.turn),
      fatal: this.fatal,
    });
    const reply =
      this.start?.reply === undefined
        ? undefined
        : { state: this.replyOut.state, why: this.replyOut.why, sound: nextSound() };
    const kept =
      this.ferretId === undefined || this.parts.kept === undefined
        ? undefined
        : { offer: this.keptOffer, entry: this.parts.kept.peek(this.ferretId) };
    this.parts.downstream.send(
      packUnit({ linkClass: this.start?.class ?? 'clean', base, words: this.words, reply, kept }),
    );
  }

  /**
   * What nobody waits for: an error out of it would be an unhandled one and end the whole daemon, with every ferret's stream. It ends this
   * stream alone, with a sentence.
   */
  private guarded(work: () => void | Promise<void>): void {
    const failed = (error: unknown): void => {
      this.parts.log.info('voice.stream.failed', {
        stream: this.parts.streamId,
        reason: (error as Error)?.name ?? 'unknown',
      });
      this.refuse('engine_failed');
    };
    try {
      void work()?.catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  // ─── ending ────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A fatal refusal: said once in a unit, then the stream closes. IT NEVER THROWS: nobody waits for it, so an error out of here would be an
   * unhandled one and end the whole daemon. A sentence that cannot be sent (longer than a unit takes) is said alone, then as its code's own
   * short one, and the close goes out whatever happens.
   */
  private refuse(code: string, words: string = sentenceOf(code)): void {
    if (this.ended) return;
    const said = (message: string, send: () => void): boolean => {
      this.fatal = { code, message };
      try {
        send();
        return true;
      } catch {
        return false;
      }
    };
    if (
      !said(words, () => this.emit()) &&
      !said(words, () => this.sendAlone()) &&
      !said(sentenceOf(code), () => this.sendAlone())
    )
      this.parts.log.info('voice.stream.unsaid', { stream: this.parts.streamId, code });
    try {
      const close = CLOSE_FOR[code] ?? STREAM_CLOSES.failed;
      // A device that lost its permission is shown nothing more, also not what still waits.
      this.endWith(close, close !== STREAM_CLOSES.forbidden);
    } catch (error) {
      this.parts.log.info('voice.stream.unclosed', {
        stream: this.parts.streamId,
        code,
        reason: (error as Error).name,
      });
    }
  }

  /** The refusal with nothing beside it. */
  private sendAlone(): void {
    const base = snapshotOf({
      state: stateOf(this.phase, this.uplink.muted),
      nonce: this.parts.nonce(),
      turn: this.turn,
      began: undefined,
      timeline: undefined,
      behind: false,
      last: undefined,
      scanned: this.unitsScanned,
      speaker: {},
      fatal: this.fatal,
    });
    this.parts.downstream.send(
      packUnit({ linkClass: this.start?.class ?? 'clean', base, words: undefined, reply: undefined }),
    );
  }

  /** Voice gives its memory back to the ferrets: this stream says so and ends. */
  madeRoom(sentence: string): void {
    this.refuse('voice_no_memory', sentence);
  }

  /** Ends the stream; with `lastWord` what was just sent goes out first ({@link closeOnceSent}). */
  private endWith(close: { readonly code: number; readonly reason: string }, lastWord = false): void {
    if (this.ended) return;
    try {
      this.finish(close.code);
    } finally {
      if (lastWord) this.closeOnceSent(close);
      else this.parts.downstream.close(close.code, close.reason);
    }
  }

  /**
   * A close throws away whatever still waits in the socket, and a unit sent in the same moment always waits: the close follows once the
   * socket is empty, {@link LAST_WORD_MS} at most, a dictation's {@link LAST_WORD_DICTATION_MS} (a device that does not read any more is not waited for).
   */
  private closeOnceSent(close: { readonly code: number; readonly reason: string }): void {
    const { downstream, clock, log, streamId } = this.parts;
    let closed = false;
    const cancels: (() => void)[] = [];
    const shut = (): void => {
      if (closed) return;
      closed = true;
      for (const cancel of cancels) cancel();
      try {
        downstream.close(close.code, close.reason);
      } catch {
        // Called by a timer or by the socket: nobody else would catch it.
        log.info('voice.stream.unclosed', { stream: streamId, code: close.code });
      }
    };
    const look = (): void => {
      if (closed) return;
      try {
        if (downstream.drained === undefined || downstream.bufferedBytes() === 0) shut();
        else cancels.push(downstream.drained(look));
      } catch {
        shut();
      }
    };
    cancels.push(clock.after(milliseconds(isDictation(this.start) ? LAST_WORD_DICTATION_MS : LAST_WORD_MS), shut));
    look();
  }

  private finish(code: number): void {
    if (this.ended) return;
    // Words still held for more speech are kept like a phone-silent turn's, never lost (the keep needs the stream still open).
    const held = this.held.take();
    if (held !== undefined && !held.short) this.deliverer.keep(held.text, held.turn); // a short turn the lock never judged, or a noise, is not offered back
    this.ended = true;
    try {
      const end = { purpose: this.start?.purpose, code, openedAt: this.openedAt };
      logStreamEnd(this.parts, { ...end, unitsIn: this.uplink.unitsIn, linesSpoken: this.replyOut.linesSpoken });
      logCallCounts(this.parts, this.replyOut.counts(), this.parts.where);
      this.speaker.end();
      this.dropStream();
      this.keywords?.close();
      for (const cancel of this.cancels.splice(0)) cancel();
      this.nonces.release();
      this.codec?.close();
      this.codec = undefined;
      this.replyOut.end();
    } finally {
      // Whatever fails above: a ferret that stays claimed would say "busy" to every call until a restart.
      this.releaseFerret?.();
      this.releaseFerret = undefined;
      this.parts.onEnd();
    }
  }
}

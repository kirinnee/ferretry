import type { TailFeed } from '@ferretry/core-ferrets/contract';
import type { Clock, SocketDownstream, SocketEnded, SocketFrame, SocketHandler } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  PAUSE_STYLES,
  defaultPauseStyle,
  SILENT_PHONE_MS,
  STREAM_CLOSES,
  STREAM_MAX_MS,
  StreamProtocolError,
  type ReplySpeakerApi,
  type StreamSnapshot,
  type StreamStart,
  StreamStartSchema,
  type StreamState,
  TICK_MS,
  TURN_MAX_MS,
  type TurnOutcome,
  UnitAssembler,
  CLASS_UNIT_SIZES,
  backlogLimitBytesOf,
  uplinkUnitBytesOf,
  WORDS_MAX_CHARS,
  type VoiceEngineApi,
  VoiceEngineError,
  type VoiceTurn,
  decodeUplinkUnit,
} from '../../../contract/index.ts';
import { TurnUnavailable } from '../google/turns.ts';
import { wasStopped } from '../native/stopped.ts';
import { Announcer, type AnnouncedPart } from './announce.ts';
import { Deliverer, type SendMessage } from './deliver.ts';
import { dictationDone, isDictation } from './dictate.ts';
import { applyGlossary } from './glossary.ts';
import { type KeptEntry, KeptOffer } from './kept.ts';
import { logStreamEnd } from './end-log.ts';
import { ReplyOut } from './reply-out.ts';
import { joinHeld, looksUnfinished } from './turn-end.ts';
import { startTailSpeak } from './tail-speak.ts';
import type { CodecPort, StreamCodec } from './opus.ts';
import { CaptureClock, saidOverReply } from './capture.ts';
import { SampleBuffer, SECOND } from './samples.ts';
import { Uplink } from './uplink.ts';
import { MAX_BUFFERED, NonceLedger, type PendingWords, UplinkRate, newWords, packUnit } from './units.ts';

/** Sentences a person reads, one per refusal code. None carries a transcript. */
const SENTENCES: Readonly<Record<string, string>> = {
  engine_behind: 'This machine is too busy to keep up, so that turn was lost. Say it again.',
  engine_timeout: 'This machine took too long to turn that into words, so that turn was lost. Say it again.',
  engine_stopped: 'The speech engine stopped on this machine, so that turn was lost. Say it again.',
  engine_overloaded: 'This machine is overloaded: three turns in a row were lost.',
  voice_no_memory: 'This machine does not have enough free memory to load speech right now.',
  voice_not_ready: 'Speech is not installed on this machine yet.',
  voice_busy: 'Another voice chat already holds this ferret.',
  voice_unavailable: 'Voice chat cannot send messages on this machine right now.',
  engine_failed: 'Speech could not start on this machine.',
  codec_failed: 'The sound codec stopped on this machine, so the voice stream ended.',
  send_refused: 'The machine could not hand that message to the ferret.',
  phone_silent: 'The device stopped answering, so that message was not sent.',
  no_words: 'No words were heard.',
  fleet_not_granted:
    'This device may not use the agent fleet, so voice chat cannot send to a ferret. Voice chat needs both the voice and the fleet permissions.',
  ferret_unknown: 'No single ferret goes by that name on this machine.',
};
/** The close each refusal ends the stream with; any other refusal is a failure on the machine. */
const CLOSE_FOR: Readonly<Record<string, { readonly code: number; readonly reason: string }>> = {
  engine_overloaded: STREAM_CLOSES.overloaded,
  voice_busy: STREAM_CLOSES.busy,
  fleet_not_granted: STREAM_CLOSES.forbidden,
};
const sentenceOf = (code: string): string => SENTENCES[code] ?? 'Something went wrong on the machine.';

/** What the stream needs from the rest of the daemon. Everything outside the audio is a port, so each is faked in tests. */
export interface StreamParts {
  /** The sound codec of a stream (Opus, in the voice host): opened at the start record, closed when the stream ends. */
  readonly codecs: CodecPort;
  /** The engine's PUBLIC API only: it loads on first use and unloads itself when idle. */
  readonly engine: Pick<VoiceEngineApi, 'openTurn' | 'detectSpeech'>;
  readonly clock: Pick<Clock, 'nowMs' | 'every' | 'after'>;
  readonly downstream: SocketDownstream;
  /** Names this stream inside every send id (`<streamId>:<turn>`). */
  readonly streamId: string;
  /** 16 lowercase hex characters, unguessable. */
  readonly nonce: () => string;
  /** `undefined` when Conversation is not loaded: a chat stream is then refused. */
  readonly send: SendMessage | undefined;
  /** Live `fleet.use`: checked at start, each grant generation, each tick and before every send. */
  readonly mayChat: () => boolean;
  /** The ferret a name or an id means (the same rule a typed send's path uses); `undefined` when none or several do. */
  readonly resolveFerret: (reference: string) => Promise<string | undefined>;
  /** Writes the audit record a typed send leaves, once per message handed over. */
  readonly recordSent: (ferretId: string) => void;
  /** This device's kept words (V-5): keep a cancelled turn's, and read what is kept for a ferret. Without it (a suite) nothing is kept. */
  readonly kept?: {
    readonly keep: (
      ferretId: string,
      kept: { readonly streamId: string; readonly turn: number; readonly words: string },
    ) => boolean;
    readonly peek: (ferretId: string) => KeptEntry | undefined;
  };
  /** Takes the one voice chat a ferret may have; `undefined` when another stream holds it. Returns the release. */
  readonly claimFerret: (ferretId: string) => (() => void) | undefined;
  /** Which session each ferret was last told voice mode is on in. Without it (a suite) a reconnect carries the marker again. */
  readonly announced?: AnnouncedPart;
  /** Machine reply voice: an asking stream gets `absent` without it (a suite); other streams never touch it.
   */
  readonly reply?: ReplySpeakerApi | undefined;
  /** The ferrets' Tail records (V-3): a machine-voice chat stream speaks its ferret's lines from them; `undefined` until Ferrets provides the feed. */
  readonly tail?: TailFeed | undefined;
  /** Called once when the stream is over, whatever ended it. */
  readonly onEnd: () => void;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
}

/** Speech that is shorter than this is not a turn (the engine's own spans already drop anything under 256 ms). */
const LEAD_IN = Math.round(0.3 * SECOND);
/** Audio the engine may owe a stream before it must say "too busy" (design §3.1). */
const BEHIND = 2 * SECOND;
/** Audio that arrives while no turn is open is kept this long, so a late speech start is not clipped. */
const IDLE_KEEP = Math.round(1.5 * SECOND);
/** The most unheard audio kept while a turn is being finished. */
const BACKLOG_KEEP = 5 * SECOND;
const FINAL_BASE_MS = 5_000;
const NO_START_MS = 5_000;
const OVERLOAD_AFTER = 3;
/** The most audio ever held: a whole turn plus the backlog; a stuck engine call cannot grow it further. */
const SAMPLES_CAP = Math.round((TURN_MAX_MS / 1000) * SECOND) + BACKLOG_KEEP;
/** A turn, or a chain of held turns, this long is sent whatever its last word is. */
const TURN_MAX_SAMPLES = (TURN_MAX_MS / 1000) * SECOND;

type Phase = 'loading' | 'idle' | 'hearing' | 'working';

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
  });
  private readonly cancels: (() => void)[] = [];
  private readonly nonces = new NonceLedger();
  private readonly rate = new UplinkRate();
  private readonly deliverer: Deliverer;
  private readonly keptOffer = new KeptOffer();
  private readonly replyOut: ReplyOut;
  private readonly announcer: Announcer;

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
  /**
   * Words that read as unfinished, waiting for the person to carry on (chat only). `speechEndMs` is on the STREAM clock, not the
   * sample clock: samples are dropped and shifted by every scan, and the hold is a wall-clock wait that must not move with them.
   * `heard` is the length of the speech in the chain so far, so a chain never outgrows `TURN_MAX_MS`.
   */
  private held: { text: string; turn: number; speechEndMs: number; heard: number } | undefined;
  private words: PendingWords | undefined;
  private last: TurnOutcome | undefined;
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

  constructor(private readonly parts: StreamParts) {
    this.replyOut = new ReplyOut({
      reply: parts.reply,
      clock: parts.clock,
      streamId: parts.streamId,
      log: parts.log,
      ended: () => this.ended,
      noteSoon: ms => this.deliverer.noteSoon(ms),
      pauseMs: () => (this.doneSamples / SECOND) * 1000,
      encode: async samples => {
        const codec = this.codec;
        if (codec === undefined) throw new Error('no codec');
        return await codec.encode(samples);
      },
      backlogBytes: () => this.parts.downstream.bufferedBytes(),
      backlogLimitBytes: () => (this.start === undefined ? 0 : backlogLimitBytesOf(this.start.class)),
      areaBytes: () => CLASS_UNIT_SIZES[this.start?.class ?? 'clean'].downOpusBytes,
    });
    this.announcer = new Announcer(parts.announced);
    this.deliverer = new Deliverer({
      parts,
      announcer: this.announcer,
      said: this.replyOut.said,
      ended: () => this.ended,
      ferretId: () => this.ferretId,
      idle: () => this.phase === 'idle' && this.held === undefined,
      refuse: code => this.refuse(code),
      settle: outcome => this.settle(outcome),
    });
  }

  async open(): Promise<void> {
    const now = this.parts.clock.nowMs();
    this.openedAt = now;
    this.lastUnitAt = now;
    this.cancels.push(this.parts.clock.every(milliseconds(TICK_MS), () => this.tick()));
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
      // One line to speak. A device that did not ask for the reply voice has no business sending one: that is a protocol error.
      if (this.start.reply !== 'machine') throw new StreamProtocolError('this stream did not ask for the reply voice');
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
    this.assembler = new UnitAssembler(uplinkUnitBytesOf(start.data.class));
    this.codec = this.parts.codecs.open(start.data.class);
    const pause = PAUSE_STYLES[start.data.style ?? defaultPauseStyle(start.data.purpose)];
    this.doneSamples = Math.round((pause.done / 1000) * SECOND);
    this.holdSamples = Math.round((pause.hold / 1000) * SECOND);
    if (start.data.reply === 'machine') this.replyOut.begin();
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
      void this.beginChat(start.data.ferretId, start.data.session);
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
    this.followTail(id);
    this.announcer.begin(id, session);
  }

  /** A machine-voice chat stream speaks what its ferret's tail says (V-3); the following ends with the stream. */
  private followTail(ferretId: string): void {
    const tail = this.parts.tail;
    if (tail === undefined || this.start?.reply !== 'machine') return;
    const { clock, streamId, log } = this.parts;
    this.cancels.push(startTailSpeak({ tail, ferretId, out: this.replyOut, clock, streamId, log }));
  }

  private begin(purpose: string): void {
    const { log, streamId } = this.parts;
    log.info('voice.stream.start', { purpose, class: this.start?.class ?? 'unknown', stream: streamId });
    void this.warmUp();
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
    if (!this.rate.admit(now)) {
      this.endWith(STREAM_CLOSES.tooFast);
      return;
    }
    this.lastUnitAt = now;
    const unit = decodeUplinkUnit(start.class, bytes);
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
    if (this.start !== undefined) this.emit();
    // The unit just sent was the last one a dictation has to say: its words are all down (or it has none), so it ends itself.
    if (dictationDone(this.start, this.last, this.words)) this.endWith(STREAM_CLOSES.ended);
    if (!this.ended && this.phase !== 'loading') void this.step();
  }

  private async warmUp(): Promise<void> {
    try {
      // One half second of silence loads the models now, so the first word is not what pays for the load.
      await this.call(() => this.parts.engine.detectSpeech(new Float32Array(SECOND / 2)));
      if (this.ended) return;
      this.phase = 'idle';
    } catch (error) {
      this.refuse(this.codeOf(error));
    }
  }

  private async step(): Promise<void> {
    if (this.stepping) return;
    this.stepping = true;
    const mutedBefore = this.uplink.muted;
    try {
      // Muting ends an open utterance; audio buffered before the mute is looked at before it is acknowledged.
      if (this.phase === 'hearing') await this.hear(this.uplink.muted);
      else if (this.phase === 'idle') {
        if (this.heldIsDue()) await this.sendHeld();
        else if (this.uplink.muted && this.samples.length <= this.seenLength) this.unitsScanned = this.uplink.unitsIn;
        else await this.scanIdle();
        // A dictation that was already muted when this pass began has had everything it sent looked at: no voice means no words.
        if (this.phase === 'idle' && mutedBefore && isDictation(this.start) && this.last === undefined)
          this.settle({ turn: this.turn, outcome: 'dropped', code: 'no_words' });
      }
    } catch (error) {
      this.failTurn(this.codeOf(error));
    } finally {
      this.stepping = false;
    }
  }

  /** An idle pass: what arrived before it read the buffer is seen (an opened turn's outcome is its acknowledgment). */
  private async scanIdle(): Promise<void> {
    const mark = this.uplink.unitsIn;
    await this.listen();
    if (this.phase === 'idle') this.unitsScanned = mark;
  }

  /** No turn is open: look at what has arrived for a voice. */
  private async listen(): Promise<void> {
    const length = this.samples.length;
    if (length > BACKLOG_KEEP) this.samples.dropBefore(length - BACKLOG_KEEP);
    const at = this.samples.length;
    if (at < SECOND / 4) return;
    const spans = await this.call(() => this.parts.engine.detectSpeech(this.samples.slice(0, at)));
    const first = spans[0];
    // Only the scanned prefix `[0, at)` may be trimmed; what arrived during the pass is unseen, and seenLength moves down with the cut.
    const cut = first === undefined ? Math.min(at, Math.max(0, this.samples.length - IDLE_KEEP)) : 0;
    if (cut > 0) this.samples.dropBefore(cut);
    this.seenLength = at - cut;
    if (first === undefined) return;
    this.turn += 1;
    // Whether the reply was being heard when the person STARTED speaking: placed by WHEN THE PHONE CAPTURED that sound
    // (`capture.ts`), never by when it arrived or when this scan got to it: a stalled or always-slow uplink cannot move a "yes"
    // said before the reply inside it.
    const began = this.samples.unitAt(first.start);
    const timeline = this.start?.timeline === 1;
    this.overReply = saidOverReply(began, this.capture, timeline, at => this.replyOut.playingAt(at));
    this.turnBegan = began === undefined ? undefined : Math.floor(began);
    this.turnStart = Math.max(0, first.start - LEAD_IN);
    this.lastSpeechEnd = spans[spans.length - 1]?.end ?? first.end;
    this.pushedTo = this.turnStart;
    this.words = undefined;
    this.last = undefined;
    this.phase = 'hearing';
  }

  /** A turn is open: find the end of the voice, and give the turn's stream the audio as it comes, so its words show while the person speaks. */
  private async hear(muted = false): Promise<void> {
    const at = this.samples.length;
    if (at - this.seenLength > BEHIND) return this.failTurn('engine_behind');
    const from = Math.max(this.turnStart, at - (this.holdSamples + SECOND));
    const spans = await this.call(() => this.parts.engine.detectSpeech(this.samples.slice(from, at)));
    this.seenLength = at;
    const last = spans[spans.length - 1];
    if (last !== undefined) this.lastSpeechEnd = Math.max(this.lastSpeechEnd, from + last.end);
    const silence = at - this.lastSpeechEnd;
    const length = at - this.turnStart;
    // A dictation is ONE take: a pause is part of it, and only Stop (the mute) or the cap ends it.
    const capped = length >= TURN_MAX_SAMPLES;
    if (muted || (!isDictation(this.start) && silence >= this.doneSamples) || capped) {
      await this.finishTurn(Math.min(at, this.lastSpeechEnd + LEAD_IN), { muted, capped }, silence);
      return;
    }
    // Only the voice and a short margin after it are given to the stream: the quiet that follows (up to the whole pause, before the
    // voice is known to be over) is held back, because Google's engine writes words into silence it is given. If the voice comes
    // back, the held audio goes in front of it, in order.
    const upTo = Math.min(at, this.lastSpeechEnd + LEAD_IN);
    if (upTo <= this.pushedTo) return;
    const heard = await (await this.stream()).push(this.samples.slice(this.pushedTo, upTo));
    this.pushedTo = upTo;
    if (this.phase === 'hearing' && heard !== undefined) this.setWords(heard, false);
  }

  /** This turn's stream, opened at the first audio (it may wait for another chat's turn to end: the engine holds one at a time). */
  private stream(): Promise<VoiceTurn> {
    this.opened ??= this.call(() => this.parts.engine.openTurn());
    return this.opened;
  }

  /** Gives the turn up: its stream is freed for the next turn at once, whatever it was doing. */
  private dropStream(): void {
    const opened = this.opened;
    this.opened = undefined;
    void opened?.then(
      turn => turn.cancel(),
      () => undefined,
    );
  }

  /** `silence`: how much quiet (samples) had followed the voice when the turn ended; it places the end of speech on the stream clock. */
  private async finishTurn(
    cut: number,
    ending: { readonly muted: boolean; readonly capped: boolean },
    silence: number,
  ): Promise<void> {
    this.phase = 'working';
    const speechEndMs = this.parts.clock.nowMs() - (Math.max(0, silence) / SECOND) * 1000;
    const turn = this.turn;
    // What the stream has not heard yet (the audio up to the cut), then the end of the turn.
    const audio = this.samples.slice(this.pushedTo, cut);
    const heardLength = Math.max(this.pushedTo, cut) - this.turnStart;
    this.samples.dropBefore(cut);
    if (this.samples.length > BACKLOG_KEEP) this.samples.dropBefore(this.samples.length - BACKLOG_KEEP);
    this.seenLength = 0;
    const heard = await this.decodeWithin(audio, heardLength);
    // A phone that died or pressed End during the decode must not send.
    if (this.ended) return;
    // Noise the model wrote as punctuation (".") is not words either.
    const text = applyGlossary(heard.text.trim()).slice(0, WORDS_MAX_CHARS);
    if (!/[\p{L}\p{N}]/u.test(text)) return this.settle({ turn, outcome: 'dropped', code: 'no_words' });
    // Said over the reply, a backchannel ("mm-hm"), a bare "Stop." (the cut itself) and the reply's own words coming back through
    // the microphone are not messages; the same words said once it is over ("yes" to a question) are sent as always.
    const onset = this.turnBegan === undefined ? undefined : this.capture.at(this.turnBegan);
    const drop = this.replyOut.dropOver({ text, purpose: this.start?.purpose, over: this.overReply, onset, turn });
    if (drop !== undefined) return this.settle({ turn, outcome: 'dropped', code: drop });
    // Words held from the turn before are the start of this one: "Our budget for dinner is" + "thirty dollars" is one message.
    const words = this.held === undefined ? text : joinHeld(this.held.text, text);
    const chain = (this.held?.heard ?? 0) + heardLength;
    if (
      this.start?.purpose === 'chat' &&
      !ending.muted &&
      !ending.capped &&
      chain < TURN_MAX_SAMPLES &&
      looksUnfinished(words)
    ) {
      // Unfinished: keep listening instead of sending half a sentence. No outcome is settled: the turn is not over.
      this.held = { text: words, turn, speechEndMs, heard: chain };
      this.parts.log.info('voice.stream.held', { stream: this.parts.streamId, turn });
      this.setWords(words, false);
      this.opened = undefined;
      this.failures = 0;
      this.phase = 'idle';
      return;
    }
    this.held = undefined;
    return this.sendWords(words, turn);
  }

  /** Whether the words held for more speech have waited their `hold`, or the person muted: they go as they are. */
  private heldIsDue(): boolean {
    const held = this.held;
    if (held === undefined) return false;
    return this.uplink.muted || this.parts.clock.nowMs() - held.speechEndMs >= (this.holdSamples / SECOND) * 1000;
  }

  private async sendHeld(): Promise<void> {
    const held = this.held;
    if (held === undefined) return;
    this.held = undefined;
    this.phase = 'working';
    await this.sendWords(held.text, held.turn);
  }

  /** The tail of a turn: the phone is proved alive by a nonce issued after the decode, then the words go (or are kept). */
  private async sendWords(text: string, turn: number): Promise<void> {
    const pausedAfter = this.nonces.seq;
    this.setWords(text, true);
    const start = this.start;
    if (start === undefined || start.purpose === 'test' || start.purpose === 'dictate')
      return this.settle({ turn, outcome: 'heard' });
    const proved = await this.nonces.proof(pausedAfter, this.parts.clock);
    if (this.ended) return;
    if (!proved) {
      this.parts.log.info('voice.stream.cancelled', { stream: this.parts.streamId, turn, code: 'phone_silent' });
      this.deliverer.keep(text, turn);
      return this.settle({ turn, outcome: 'cancelled', code: 'phone_silent' });
    }
    await this.deliverer.deliver(text, turn);
  }

  private finalBudget(samples: number): number {
    return FINAL_BASE_MS + ((samples / SECOND) * 1000) / 2;
  }

  /**
   * The rest of the audio and the end of the turn, within a budget. A turn that does not answer in time is GIVEN UP, not left
   * running: its stream is freed at once (the engine ends what is stuck), so the next turn is not made to wait behind it.
   */
  private async decodeWithin(audio: Float32Array, turnSamples: number): Promise<{ readonly text: string }> {
    let timer: (() => void) | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = this.parts.clock.after(milliseconds(this.finalBudget(turnSamples)), () => reject(new StreamTimeout()));
    });
    const work = (async () => {
      const turn = await this.stream();
      if (audio.length > 0) await turn.push(audio);
      return await turn.finish();
    })();
    // A late failure of work that was given up is not news.
    work.catch(() => undefined);
    try {
      return await Promise.race([work, late]);
    } catch (error) {
      if (error instanceof StreamTimeout) this.dropStream();
      throw error;
    } finally {
      timer?.();
    }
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
    this.last = outcome;
    this.failures = 0;
    this.phase = 'idle';
    if (outcome.outcome !== 'sent') this.deliverer.noteSoon(0);
  }

  private failTurn(code: string): void {
    if (this.ended) return;
    // A engine that cannot load or has no memory ends the stream: every turn would fail the same way.
    if (code === 'voice_no_memory' || code === 'voice_not_ready' || code === 'engine_failed') {
      this.refuse(code);
      return;
    }
    this.dropStream();
    this.failures += 1;
    this.words = undefined;
    this.samples.dropBefore(this.samples.length);
    this.seenLength = 0;
    this.last = { turn: this.turn, outcome: 'failed', code };
    this.phase = 'idle';
    this.parts.log.info('voice.stream.turn_failed', { stream: this.parts.streamId, turn: this.turn, code });
    if (this.failures >= OVERLOAD_AFTER) this.refuse('engine_overloaded');
  }

  private codeOf(error: unknown): string {
    if (error instanceof StreamTimeout) return 'engine_timeout';
    // Another chat held the one transcriber for the whole wait: this turn is lost, the healthy engine and this stream are not.
    if (error instanceof TurnUnavailable) return 'engine_behind';
    // A speech host that stopped (a crash, a deadline) loses THIS turn; the engine starts a new one, and after three in a row falls back.
    if (wasStopped(error)) return 'engine_stopped';
    if (error instanceof VoiceEngineError) {
      if (error.code === 'no_memory') return 'voice_no_memory';
      if (error.code === 'not_ready') return 'voice_not_ready';
      return 'engine_failed';
    }
    return 'engine_failed';
  }

  // ─── downlink ──────────────────────────────────────────────────────────────────────────────────────────────────

  private state(): StreamState {
    if (this.phase === 'loading') return 'loading';
    if (this.uplink.muted) return 'muted';
    return this.phase === 'idle' ? 'listening' : this.phase;
  }

  private setWords(text: string, final: boolean): void {
    this.words = newWords(this.words, this.turn, applyGlossary(text), final);
  }

  /** One unit: always parseable alone, always carrying a fresh nonce, with the next piece of the words that fits. */
  private emit(): void {
    if (this.ended) return;
    if (this.parts.downstream.bufferedBytes() > MAX_BUFFERED) {
      this.endWith(STREAM_CLOSES.overloaded);
      return;
    }
    const nonce = this.parts.nonce();
    this.nonces.issue(nonce);
    const base: StreamSnapshot = {
      v: 2,
      state: this.state(),
      nonce,
      turn: this.turn,
      // Only a device on the audio timeline reads `began`: an older page refuses a snapshot key it does not know (review 3361).
      ...(this.turnBegan === undefined || this.start?.timeline !== 1 ? {} : { began: this.turnBegan }),
      ...(this.last === undefined ? {} : { last: this.last }),
      scanned: this.unitsScanned,
      ...(this.fatal === undefined ? {} : { error: this.fatal }),
    };
    const reply =
      this.start?.reply === 'machine' ? { state: this.replyOut.state, sound: this.replyOut.nextSound() } : undefined;
    const kept =
      this.ferretId === undefined || this.parts.kept === undefined
        ? undefined
        : { offer: this.keptOffer, entry: this.parts.kept.peek(this.ferretId) };
    this.parts.downstream.send(
      packUnit({ linkClass: this.start?.class ?? 'clean', base, words: this.words, reply, kept }),
    );
  }

  // ─── ending ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** A fatal refusal: said once in a unit, then the stream closes. */
  private refuse(code: string): void {
    if (this.ended) return;
    this.fatal = { code, message: sentenceOf(code) };
    try {
      this.emit();
    } finally {
      this.endWith(CLOSE_FOR[code] ?? STREAM_CLOSES.failed);
    }
  }

  private endWith(close: { readonly code: number; readonly reason: string }): void {
    if (this.ended) return;
    this.finish(close.code);
    this.parts.downstream.close(close.code, close.reason);
  }

  private finish(code: number): void {
    if (this.ended) return;
    // Words still held for more speech are kept like a phone-silent turn's, never lost (the keep needs the stream still open).
    if (this.held !== undefined) {
      this.deliverer.keep(this.held.text, this.held.turn);
      this.held = undefined;
    }
    this.ended = true;
    const end = { purpose: this.start?.purpose, code, openedAt: this.openedAt };
    logStreamEnd(this.parts, { ...end, unitsIn: this.uplink.unitsIn, linesSpoken: this.replyOut.linesSpoken });
    this.dropStream();
    for (const cancel of this.cancels.splice(0)) cancel();
    this.nonces.release();
    this.releaseFerret?.();
    this.releaseFerret = undefined;
    this.codec?.close();
    this.codec = undefined;
    this.replyOut.end();
    this.parts.onEnd();
  }
}

/** The final decode did not answer within its budget. */
class StreamTimeout extends Error {}

/**
 * The browser's end of the voice stream (`GET /v1/voice/stream`, unit 4): the microphone goes up in constant 40 ms
 * units, and the machine's snapshots come down every 200 ms. Everything the person sees (live words, what the machine is
 * doing, how the last turn ended) is read from those snapshots; nothing is guessed here.
 *
 * Audio leaves the page only through the shell's own socket (`PluginClient.socket`), so it is sealed end to end on
 * every carrier. It is never stored.
 */
import {
  type ReplyState,
  type ReplyWhy,
  type SampleCut,
  type SpeakerAnswer,
  type SpeakerLevel,
  STREAM_CLOSES,
  StreamProtocolError,
  type PlayedCounts,
  type StreamSnapshot,
  type StreamStart,
  type StreamState,
  type TextCut,
  UnitAssembler,
  WordsAssembler,
  decodeDownlinkUnit,
  downlinkUnitBytesOf,
  encodeDropFrame,
  encodeHushFrame,
  encodeSpeakFrame,
  encodeClaimFrame,
  encodeInterruptedFrame,
  encodeLevelFrame,
  encodePlayedFrame,
  encodeSpeakerFrame,
  encodeUplinkUnit,
  fitSpeakText,
  framesFor,
} from '../../../contract/index.ts';
import type { PluginClient, PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { replyHeard, replyPlace, type ReplyRoute, whenRouteReady } from './pausable-player.ts';
import type { MicHearing, MicSource, MicState, MicUnit } from './mic-types.ts';

export type { MicHearing, MicSource, MicState, MicUnit };

export const VOICE_STREAM_ROUTE = 'GET /v1/voice/stream';

/** The machine's sound for a reply line, played as it arrives: 40 ms Opus packets, in order, with no gap the machine did not make. */
export interface ReplyPlayer extends ReplyRoute {
  /**
   * The packets of one downlink unit, decoded here, in order. `samples` is how much of them is sound (the last frame of a line is
   * zero padded). `line` is the id the machine gave the line this sound belongs to.
   */
  play(packets: readonly Uint8Array[], samples: number, line: number): void;
  /**
   * Where the person's ears are in what was played since the last `stop`: the line sounding now and how many of its samples
   * were heard (every line before it whole), or the newest line wholly heard, or `undefined` when nothing has played.
   */
  position(): SampleCut | undefined;
  /** Silences everything queued at once. */
  stop(): void;
  /** How much sound is still waiting to be heard, in milliseconds: sound handed over and still being decoded counts. */
  remainingMs(): number;
  /** True once this device's sound decoder could not open: nothing it is given is heard, so the device's own voice must read. */
  failed?(): boolean;
  /** How many pieces of sound were actually scheduled to play since this player was made; 0 means nothing was ever heard, whatever else was said. */
  scheduled?(): number;
  /**
   * What the person heard of the holes in the reply since `countFromNow`, in numbers (`play-counts.ts`): the machine's line of counts at the
   * end of a call is made of it. A player that does not count leaves it out, and the machine then says "not known".
   */
  playCounts?(): PlayedCounts;
  /** A stream opened: counts start over, because the machine counts from its own start. */
  countFromNow?(): void;
  /** The page sent line `line` to the machine to be spoken: a pause between two lines begins no earlier than this, never in the person's own talk. */
  lineAsked?(line: number): void;
  close(): void;
}

/** What happened to one line sent to the machine to be spoken. */
export interface SpeechLineEvent {
  readonly id: number;
  /** `started`: its first sound arrived. `finished`: all its sound has arrived. `failed`: the machine could not speak it (`code`). */
  readonly event: 'started' | 'finished' | 'failed';
  readonly code?: string;
  /** Only `started`: milliseconds from sending the line to its first sound arriving. */
  readonly firstSoundMs?: number;
}

/** What the person had heard when a stream ended: read BEFORE its player is silenced, because a stopped player knows nothing. */
export interface HeardCut {
  /** Every line up to this id was wholly heard; `-1`: none was. */
  readonly through: number;
  /** The line the ears were in and how many of its samples were heard (a line sent to the player but still 150 ms from sounding is at 0). Every later line was not heard. */
  readonly into?: SampleCut;
}

/** One piece of a line the machine speaks: what it says, where it starts in the line's text, and where each word starts in the line's sound. */
export interface LineWordsEvent {
  readonly id: number;
  /** Characters into the line's spoken text where `text` starts. */
  readonly offset: number;
  readonly text: string;
  /** Milliseconds from the line's first sound to the start of each word of `text`. */
  readonly wordsMs: readonly number[];
}

export interface VoiceStreamEvents {
  /** Where the machine's reply voice is, whenever it changes. Only a stream that asked for it. */
  readonly onReply?: (state: ReplyState, why: ReplyWhy | undefined) => void;
  /** One line's progress. Only a stream that asked for the reply voice. */
  readonly onSpeech?: (line: SpeechLineEvent) => void;
  /** The stream is ending: what had really been heard, told before the owners of its lines learn it is over. Only a stream that asked for the reply voice. */
  readonly onHeardCut?: (heard: HeardCut) => void;
  /** The estimated start of each word of a piece of a line the machine is speaking, with the piece's sound. Only a stream that asked for the reply voice. */
  readonly onLineWords?: (words: LineWordsEvent) => void;
  /** Every snapshot, as it arrives. */
  readonly onSnapshot: (snapshot: StreamSnapshot) => void;
  /** A whole revision of the turn's words, once its last fragment is in. */
  readonly onWords: (words: { readonly turn: number; readonly text: string; readonly final: boolean }) => void;
  /** The stream is over. `refusal` is the machine's own sentence when it said why; `code` the close code. */
  readonly onEnded: (ended: {
    readonly code: number | undefined;
    readonly reason: string;
    /** The HTTP status of a stream refused before it opened. */
    readonly status?: number;
    readonly sentence?: string;
  }) => void;
  /** The microphone could not be opened (permission, no device). */
  readonly onMicFailed: (cause: unknown) => void;
  /** The microphone paused or came back; the stream stays open. */
  readonly onMicState?: (state: MicState) => void;
}

export interface VoiceStreamOptions {
  /**
   * Whether the person has the microphone muted NOW: the microphone starts so, from its first unit. Every connection has a new
   * microphone that knows nothing of the last one, so a chat that is not told starts MUTED. A test or a dictation has no Mute on screen: live.
   */
  readonly muted?: boolean;
  /** Where the machine's sound is played. Required for a stream that asked for the reply voice. */
  readonly player?: ReplyPlayer;
  /** Whether the machine's sound may be heard, asked as it arrives: never in a call this device reads, or two voices would speak in it. Absent: yes. */
  readonly plays?: () => boolean;
  /** Milliseconds, monotonic. A suite supplies its own. */
  readonly now?: () => number;
  /**
   * Told every unit as it is SENT (silence while muted): barge-in hears what the machine hears, never a muted person. `local`:
   * the real sound under the phone's own voice, where `pcm` is silence (never sent). Keep neither (the microphone's buffers).
   * `heard`: the CAPTURE mark sent upstream (not the player now; `undefined` from a mic that cannot stamp). `echo`, `raw`, `place`: {@link MicUnit}.
   */
  readonly onMicUnit?: (
    pcm: Int16Array,
    local?: Int16Array,
    heard?: boolean,
    echo?: number,
    raw?: Int16Array,
    place?: SampleCut,
  ) => void;
}

/** Something that listens to a stream. Returned by every `on…` seam: call it to stop listening. */
type Unlisten = () => void;

export interface VoiceStreamHandle {
  /**
   * SEAMS (V-0): later features listen here instead of editing this file. A listener may be added or removed at any time, runs
   * in the order it was added, and one that throws is skipped (a listener never ends the stream or starves the next one).
   *
   * Every snapshot, as it arrives (before its words are assembled).
   */
  onSnapshot(listener: (snapshot: StreamSnapshot) => void): Unlisten;
  /** The machine's state for the turn changed: called with the snapshot's turn and its new state (the first snapshot included). */
  onTurnState(listener: (turn: number, state: StreamState) => void): Unlisten;
  /** Whether the person can be heard ({@link MicHearing}): called now with what it is, and each time it changes. */
  onHearing(listener: (hearing: MicHearing) => void): Unlisten;
  /** The first sound of a reply line reached this device: called once per line with the machine's id for it. */
  onFirstLine(listener: (lineId: number) => void): Unlisten;
  /**
   * A reply line was HANDED to the machine to be spoken (sent, or held until the stream opens): called once per piece `speak`
   * makes, with its id, before any sound of it exists. The machine speaks lines in the order they were handed over, so whatever
   * is said after this comes after that line.
   */
  onLineSent(listener: (lineId: number) => void): Unlisten;
  /** Bytes this stream has handed to the socket so far (text and binary frames; the shell's own sealing and framing are not counted). */
  bytesSent(): number;
  /** Bytes of frames this stream has received from the socket so far (same measure). */
  bytesReceived(): number;
  /**
   * Sends a reply line to the machine to be spoken, cut into pieces that each fit one frame. Each piece is a line of its
   * own with its own id, in order; the ids and their words are returned so the caller can read a failed one itself. A line
   * spoken before the stream has opened is held and sent right after the start record (a frame sent earlier is dropped).
   */
  speak(text: string): readonly { readonly id: number; readonly text: string }[];
  /**
   * Takes back lines that were sent and have not begun to play (a newer progress line outdated them): the machine does not
   * speak them, and any sound of theirs that still arrives is ignored. A line already heard from is left to finish.
   */
  drop(ids: readonly number[]): void;
  /**
   * Stops the reply voice at once (barge-in): the sound already queued here is silenced, the machine is told to drop the
   * lines it has not spoken, and the sound of every line sent so far is ignored if it still arrives.
   */
  hush(): void;
  /**
   * The PERSON stops the reply (they talked over it, or said stop): a hush that also tells the machine where their ears were,
   * so it can tell the ferret what was heard and what was not. Where nothing had played yet, that is "nothing heard".
   * `said` is given when the DEVICE's own voice was speaking (the machine made no sound to count): the words it got through
   * and the words it did not, and the machine builds the same note from them.
   */
  interrupt(said?: TextCut): void;
  /**
   * Runs `stop`, the person's stop made by the words of spoken turn `turn` (a "Stop." judged theirs): a person's hush it makes names
   * that turn, so the machine tells the ferret to wait for THAT stop only. Hushes made after it returns name none (a tap, a mute).
   */
  voiced(turn: number, stop: () => void): void;
  /** The person's answer to the machine's speaker question `ask` (`speaker.ts`): "me", "admit" or "ignore". Sent only while the stream is open. */
  answerSpeaker(ask: number, answer: SpeakerAnswer): void;
  /** "That was me": the person says the turn the speaker lock dropped was theirs (`speaker.ts`). Sent only while the stream is open. */
  claimTurn(turn: number): void;
  /** How strict the speaker lock is from now on (`speaker.ts`): the machine judges the next window at this level. Sent only while the stream is open. */
  lockLevel(level: SpeakerLevel): void;
  /** The page interrupted the ferret's work for the words of spoken turn `turn`: the machine sends that turn's stop plain (one interrupt per turn). */
  interruptedTurn(turn: number): void;
  /** How many microphone units have gone to the machine so far (muted zeros included): what `scanned` in a snapshot counts against. */
  unitsSent(): number;
  /** Leaves on purpose: tells the machine, then closes. */
  stop(): void;
  /**
   * Closes this stream to open the next for the same voice mode (a link-class switch): no `end`, and not a normal close, so the
   * machine treats it as a link that went and the same session reopening cancels its exit. Voice mode stays on.
   */
  reopen(): void;
  setMuted(muted: boolean): void;
  /** Under the phone's own voice: the microphone is heard by this page only, zeros go upstream (see {@link MicSource.setLocalOnly}). */
  setLocalOnly(on: boolean): void;
  /** Barge-in fired: the kept 600 ms of real sound goes upstream in order, then live audio. */
  release(): void;
}

type SocketClient = Pick<PluginClient, 'socket'>;

/** A socket that opens once `ready` resolves; before that nothing is sent, and closing it means it never opens. */
function socketAfter(
  ready: Promise<void>,
  open: () => PluginSocket,
  failed: (cause: unknown) => void,
  unopened: () => void,
): PluginSocket {
  let real: PluginSocket | undefined;
  let over = false;
  ready.then(
    () => {
      if (over) return;
      try {
        real = open();
      } catch {
        // The client refuses by throwing (it is closed, or voice is no longer allowed here): nobody else would hear of it.
        unopened();
      }
    },
    (cause: unknown) => {
      if (!over) failed(cause);
    },
  );
  return {
    send: frame => real?.send(frame),
    close: (code, reason) => {
      over = true;
      real?.close(code, reason);
    },
  };
}

/**
 * Opens the stream once the browser has its answer about the microphone ({@link MicSource.ask}), and starts the microphone once the
 * machine has accepted it (a unit sent earlier would be dropped).
 * A downlink unit that does not parse ends the stream with a protocol error, as the machine does for the uplink.
 */
/** The machine's own words in the answer that refused a stream before it opened. */
const refusedSentence = (body: unknown): string | undefined => {
  const said = (body as { readonly error?: unknown } | null | undefined)?.error;
  return typeof said === 'string' && said !== '' ? said : undefined;
};

export function openVoiceStream(
  client: SocketClient,
  start: StreamStart,
  mic: MicSource,
  events: VoiceStreamEvents,
  options: VoiceStreamOptions = {},
): VoiceStreamHandle {
  if (client.socket === undefined) throw new Error('this browser has no way to open a voice stream');
  const wantsReply = start.reply !== undefined;
  if (wantsReply && options.player === undefined)
    throw new Error('a stream that asks for the reply voice needs a player');
  const now = options.now ?? (() => performance.now());
  const linkClass = start.class;
  const assembler = new UnitAssembler(downlinkUnitBytesOf(linkClass));
  const sentAt = new Map<number, number>();
  const began = new Set<number>();
  /** The samples of each line handed to the player so far, and the lines whose last sound has arrived: what "heard to its end" needs. */
  const handed = new Map<number, number>();
  const lastIn = new Set<number>();
  /** Lines taken back before any sound was heard: whatever of theirs still arrives is not played. */
  const droppedIds = new Set<number>();
  /** Sound of a line numbered below this is from before a hush and is never played. */
  let hushedBelow = 0;
  let nextLine = 0;
  /** The spoken turn whose words are stopping the reply, only while {@link VoiceStreamHandle.voiced} runs its stop. */
  let voicedTurn: number | undefined;
  /** Whether the start record has gone: a line spoken before then waits in `held`, since the transport drops it. */
  let opened = false;
  /** The level the person last asked for and the one the start record carried: a change made before the stream opened goes out once it has. */
  let wantedLevel: SpeakerLevel | undefined;
  const startedLevel: SpeakerLevel = 'speakerLevel' in start ? (start.speakerLevel ?? 'normal') : 'normal';
  let held: { readonly id: number; readonly text: string }[] = [];
  let replyState: ReplyState | undefined;
  let replyWhy: ReplyWhy | undefined;
  const words = new WordsAssembler();
  let echo: string | undefined;
  /**
   * The mute edges the machine has not been told, oldest first: one rides each unit. A Mute and an Unmute with no unit between them (the
   * encoder or the page was held) are both told, or the machine would go on with the turn the Mute ended.
   */
  const edges: ('muted' | 'unmuted')[] = [];
  if (options.muted ?? start.purpose === 'chat') {
    edges.push('muted');
    mic.setMuted(true);
  }
  let unitsSent = 0;
  let sentBytes = 0;
  let receivedBytes = 0;
  let lastTurnState: { readonly turn: number; readonly state: StreamState } | undefined;
  const snapshotListeners = new Set<(snapshot: StreamSnapshot) => void>();
  const turnStateListeners = new Set<(turn: number, state: StreamState) => void>();
  const firstLineListeners = new Set<(lineId: number) => void>();
  const lineSentListeners = new Set<(lineId: number) => void>();
  const hearingListeners = new Set<(hearing: MicHearing) => void>();
  let hearing: MicHearing = 'starting';
  const hears = (next: MicHearing): void => {
    if (next === hearing) return;
    hearing = next;
    notify(hearingListeners, next);
  };
  let ended = false;
  let sentence: string | undefined;

  const byteLengthOf = (frame: string | ArrayBuffer | ArrayBufferView): number =>
    typeof frame === 'string' ? new TextEncoder().encode(frame).byteLength : frame.byteLength;
  const notify = <A extends unknown[]>(listeners: ReadonlySet<(...args: A) => void>, ...args: A): void => {
    for (const listener of [...listeners]) {
      try {
        listener(...args);
      } catch {
        // A listener is not the stream's business: it never ends the stream or starves the listeners after it.
      }
    }
  };
  const listen = <L>(listeners: Set<L>, listener: L): Unlisten => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const transmit = (frame: string | Uint8Array): void => {
    sentBytes += byteLengthOf(frame);
    socket.send(frame);
  };

  /** A unit's audio is one line's sound, or the end of one line and the start of the next (`next`): each part is heard on its own. */
  const hearUnit = (audio: NonNullable<StreamSnapshot['audio']>, packets: readonly Uint8Array[]): void => {
    const { next, ...first } = audio;
    const firstFrames = framesFor(first.samples);
    hear(first, packets.slice(0, firstFrames));
    if (next !== undefined) hear(next, packets.slice(firstFrames));
  };

  const hear = (audio: Omit<NonNullable<StreamSnapshot['audio']>, 'next'>, packets: readonly Uint8Array[]): void => {
    if (audio.id < hushedBelow || droppedIds.has(audio.id)) return;
    if (packets.length > 0 && options.plays?.() !== false) {
      options.player?.play(packets, audio.samples, audio.id);
      handed.set(audio.id, (handed.get(audio.id) ?? 0) + audio.samples);
      if (!began.has(audio.id)) {
        began.add(audio.id);
        notify(firstLineListeners, audio.id);
        const at = sentAt.get(audio.id);
        events.onSpeech?.({
          id: audio.id,
          event: 'started',
          ...(at === undefined ? {} : { firstSoundMs: Math.round(now() - at) }),
        });
      }
    }
    if (audio.failed !== undefined) events.onSpeech?.({ id: audio.id, event: 'failed', code: audio.failed });
    else if (audio.last) events.onSpeech?.({ id: audio.id, event: 'finished' });
    if (audio.last) {
      sentAt.delete(audio.id);
      lastIn.add(audio.id);
    }
  };

  /** Sends one line to be spoken; its first sound is timed from now, when it really left. */
  const sendLine = (id: number, text: string): void => {
    sentAt.set(id, now());
    options.player?.lineAsked?.(id);
    transmit(encodeSpeakFrame({ t: 'speak', id, text }));
  };

  /**
   * A line is "started" when its packets reach the player, which sounds them 150 ms later: only the player knows what was heard. The
   * line the ears are in (or last were in) is wholly heard only once its LAST sound arrived and every sample of it was heard: a line
   * whose sound drained before the rest of it reached this device is half heard, and goes on from the word after the last heard.
   * It is judged from that line's own samples only: a later line still decoding is the later line's business, never this one's.
   */
  const heardCut = (player: ReplyPlayer): HeardCut => {
    const at = player.position();
    if (at === undefined) return { through: -1 };
    const whole = lastIn.has(at.id) && at.samples >= (handed.get(at.id) ?? 0);
    return whole ? { through: at.id } : { through: at.id - 1, into: at };
  };

  const finish = (code: number | undefined, reason: string, status?: number): void => {
    if (ended) return;
    ended = true;
    if (options.player !== undefined) events.onHeardCut?.(heardCut(options.player));
    options.player?.stop();
    mic.stop();
    events.onEnded({
      code,
      reason,
      ...(status === undefined ? {} : { status }),
      ...(sentence === undefined ? {} : { sentence }),
    });
  };

  const micFailed = (cause: unknown): void => {
    events.onMicFailed(cause);
    handle.stop();
  };
  const listeners: PluginSocketListeners = {
    onOpen: () => {
      // The audio timeline (`timeline`): this page reads `began` and marks every unit captured while its reply was heard.
      // `behind`: this page reads the mark that says the machine is late with the open turn (it is sent, late).
      transmit(JSON.stringify({ ...start, timeline: 1, behind: 1 }));
      whenRouteReady(options.player, () => {
        opened = !ended;
        if (opened) options.player?.countFromNow?.();
        if (opened && wantedLevel !== undefined && wantedLevel !== startedLevel)
          transmit(encodeLevelFrame({ t: 'level', level: wantedLevel }));
        for (const line of opened ? held.splice(0) : []) sendLine(line.id, line.text);
      });
      mic.markHeard?.(() => replyHeard(options.player)); // at capture: a lagging encoder cannot move a "yes" into the reply
      mic.markPlace?.(() => replyPlace(options.player)); // at capture too: the word the reply was saying when it was heard
      mic
        .start(
          unit => {
            if (ended) return;
            // Muted time is silence by contract: the microphone makes it where it captures, so what is sent is what it gave.
            try {
              // The mark the microphone stamped at CAPTURE: the player now may be long past that moment (review 3361 fix2, 2).
              const marks = { heard: unit.heard === true, preRoll: unit.preRoll === true };
              transmit(
                encodeUplinkUnit(linkClass, { packet: unit.packet, control: edges[0] ?? 'none', echo, ...marks }),
              );
              // An edge rides ONE unit; the next is plain audio again. Taken here, before a listener below can add the next edge.
              edges.shift();
            } catch {
              // A packet that does not fit its unit is never sent bigger: the stream ends, and the machine is told.
              micFailed(new Error('the sound encoder made a packet that does not fit'));
              return;
            }
            unitsSent += 1;
            hears(unit.silent === true ? 'muted' : 'open');
            options.onMicUnit?.(unit.samples, unit.local, unit.heard, unit.echo, unit.raw, unit.place);
          },
          linkClass,
          micFailed,
          events.onMicState,
        )
        .catch(micFailed);
    },
    onFrame: frame => {
      if (ended) return;
      receivedBytes += byteLengthOf(frame);
      if (typeof frame === 'string') return;
      try {
        for (const unit of assembler.push(frame)) {
          const decoded = decodeDownlinkUnit(linkClass, unit);
          const snapshot = decoded.snapshot;
          echo = snapshot.nonce;
          if (snapshot.reply !== undefined && (snapshot.reply !== replyState || snapshot.replyWhy !== replyWhy)) {
            replyState = snapshot.reply;
            replyWhy = snapshot.replyWhy;
            events.onReply?.(snapshot.reply, snapshot.replyWhy);
          }
          if (snapshot.audio !== undefined) hearUnit(snapshot.audio, decoded.packets);
          const caption = snapshot.line;
          if (caption?.wordsMs !== undefined)
            events.onLineWords?.({
              id: caption.id,
              offset: caption.offset,
              text: caption.text,
              wordsMs: caption.wordsMs,
            });
          if (snapshot.error !== undefined) sentence = snapshot.error.message;
          if (lastTurnState?.turn !== snapshot.turn || lastTurnState.state !== snapshot.state) {
            lastTurnState = { turn: snapshot.turn, state: snapshot.state };
            notify(turnStateListeners, snapshot.turn, snapshot.state);
          }
          notify(snapshotListeners, snapshot);
          events.onSnapshot(snapshot);
          if (snapshot.words !== undefined) {
            const whole = words.accept(snapshot.words);
            if (whole !== undefined) events.onWords({ turn: whole.turn, text: whole.text, final: whole.final });
          }
        }
      } catch (error) {
        if (!(error instanceof StreamProtocolError)) throw error;
        socket.close(STREAM_CLOSES.protocol.code, STREAM_CLOSES.protocol.reason);
        finish(STREAM_CLOSES.protocol.code, STREAM_CLOSES.protocol.reason);
      }
    },
    onClose: (reason, code, refusal) => {
      sentence ??= refusedSentence(refusal?.body);
      finish(code, reason, refusal?.status);
    },
  };
  const connect = client.socket.bind(client);
  const open = (): PluginSocket => connect(VOICE_STREAM_ROUTE, {}, listeners);
  const socket =
    mic.ask === undefined
      ? open()
      : socketAfter(mic.ask(), open, micFailed, () => finish(undefined, 'The connection could not be opened'));

  /** Tells the machine what the person heard so far (numbers only, a total that replaces the one before), for the line of counts at the end of the call. */
  const sendPlayed = (): void => {
    const counts = options.player?.playCounts?.();
    if (counts === undefined || !wantsReply || !opened) return;
    try {
      transmit(encodePlayedFrame(counts));
    } catch {
      // The socket was already gone: the machine says "not known".
    }
  };

  const hush = (person: boolean, said?: TextCut): void => {
    if (ended) return;
    const cut = person ? (said ?? options.player?.position() ?? { id: 0, samples: 0 }) : undefined;
    options.player?.stop();
    sendPlayed();
    hushedBelow = nextLine;
    sentAt.clear();
    began.clear();
    // Lines still held never reached the machine: dropping them is the whole hush.
    held = [];
    if (wantsReply && opened) transmit(encodeHushFrame(cut, cut === undefined ? undefined : voicedTurn));
  };

  const handle: VoiceStreamHandle = {
    onSnapshot: listener => listen(snapshotListeners, listener),
    onTurnState: listener => listen(turnStateListeners, listener),
    onFirstLine: listener => listen(firstLineListeners, listener),
    onLineSent: listener => listen(lineSentListeners, listener),
    onHearing: listener => {
      listener(hearing);
      return listen(hearingListeners, listener);
    },
    bytesSent: () => sentBytes,
    bytesReceived: () => receivedBytes,
    speak: text => {
      if (!wantsReply || ended) return [];
      const lines: { id: number; text: string }[] = [];
      for (const piece of fitSpeakText(text)) {
        const id = nextLine;
        nextLine += 1;
        if (opened) sendLine(id, piece);
        else held.push({ id, text: piece });
        lines.push({ id, text: piece });
        notify(lineSentListeners, id);
      }
      return lines;
    },
    drop: ids => {
      if (!wantsReply || ended) return;
      for (const id of ids) {
        // Sound of a line already heard from plays on: only a line nobody has heard is taken back.
        if (began.has(id)) continue;
        sentAt.delete(id);
        droppedIds.add(id);
        const waiting = held.findIndex(line => line.id === id);
        if (waiting !== -1) held.splice(waiting, 1);
        else if (opened) transmit(encodeDropFrame(id));
      }
    },
    answerSpeaker: (ask, answer) => {
      if (opened && !ended) transmit(encodeSpeakerFrame({ t: 'speaker', ask, answer }));
    },
    claimTurn: turn => {
      if (opened && !ended) transmit(encodeClaimFrame({ t: 'claim', turn }));
    },
    lockLevel: level => {
      wantedLevel = level;
      if (opened && !ended) transmit(encodeLevelFrame({ t: 'level', level }));
    },
    interruptedTurn: turn => {
      if (opened && !ended) transmit(encodeInterruptedFrame({ t: 'interrupted', turn }));
    },
    unitsSent: () => unitsSent,
    hush: () => hush(false),
    interrupt: said => hush(true, said),
    voiced: (turn, stop) => {
      voicedTurn = turn;
      try {
        stop();
      } finally {
        voicedTurn = undefined;
      }
    },
    stop: () => {
      if (ended) return;
      // The machine hears "end" in a unit of its own, then the close: it stops listening at once and frees its place.
      sendPlayed();
      try {
        transmit(encodeUplinkUnit(linkClass, { packet: new Uint8Array(0), control: 'end', echo }));
      } catch {
        // The socket was already gone: closing is all that is left.
      }
      socket.close(STREAM_CLOSES.ended.code, STREAM_CLOSES.ended.reason);
      finish(STREAM_CLOSES.ended.code, STREAM_CLOSES.ended.reason);
    },
    reopen: () => {
      if (ended) return;
      sendPlayed();
      socket.close(STREAM_CLOSES.reopening.code, STREAM_CLOSES.reopening.reason);
      finish(STREAM_CLOSES.reopening.code, STREAM_CLOSES.reopening.reason);
    },
    setMuted: next => {
      const edge = next ? 'muted' : 'unmuted';
      if (edges.at(-1) !== edge) edges.push(edge);
      // Three in a row end where the first one did: that one is enough.
      if (edges.length > 2) edges.splice(0, 2);
      mic.setMuted(next);
      // From here nothing real leaves; after Unmute it stays "muted" until real sound does.
      if (next && hearing === 'open') hears('muted');
    },
    setLocalOnly: on => mic.setLocalOnly?.(on),
    release: () => mic.release?.(),
  };
  return handle;
}

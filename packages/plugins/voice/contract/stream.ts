import { z } from 'zod';

/**
 * The voice stream (`GET /v1/voice/stream`, design `docs/design/voice-modes.md` §3.1, v2 since V-2): the phone or browser sends
 * its microphone to the machine, and the machine answers with the words it hears (and, when asked, the reply's voice). It is a §14
 * stream session, so the same route table, capability guard and device proof serve it on every carrier, and a relay changes nothing.
 *
 * BOTH DIRECTIONS ARE FIXED-SIZE BINARY UNITS, and the size is fixed PER LINK CLASS ({@link CLASS_UNIT_SIZES}): a relay sees
 * only that a stream is open and its constant rates, never when anyone speaks or pauses. Audio is Opus at a CONSTANT bitrate with
 * no DTX, so a packet is the same length whether it holds speech or silence; muted time is encoded silence, and the downlink is a
 * fixed tick. A `bytes` record's boundaries are not preserved, so each side re-assembles units from the byte stream
 * ({@link UnitAssembler}).
 *
 *  - UPLINK, every 40 ms: the Opus area (one 40 ms packet, zero padded to the class's size), then the control slot
 *    (`[control, 8 echo bytes, packet length (2 bytes), zero padding]`).
 *  - DOWNLINK, every 200 ms: the audio area (up to five 40 ms packets back to back, zero padded), then the
 *    snapshot slot (a 2-byte length, UTF-8 JSON, zero padding). How many packets there are, and how long each is, ride in the
 *    snapshot (`packets`). A packet that does not fit its area is a protocol error, never a bigger unit.
 *
 * THE REPLY VOICE. A stream that asks for it (`reply: 'machine'` in its start record) gets the machine's speech in the audio
 * area. The browser sends each `<voice>` line as a fixed-size text frame (`speak`), the machine speaks it with Kokoro, and the
 * audio comes back at the speed it plays. Every unit has one size and one cadence, so a relay learns that a stream is open and
 * nothing of when anything is said; what it can see is that a reply line was sent, which the ordinary event stream already shows.
 *
 * Owner decision O1 (2026-11-24): there is NO countdown. The machine sends the message at once after the pause, so the
 * old `shown`, `hold` and `send-now` controls do not exist. What keeps a dead phone from sending is the nonce proof:
 * the send waits for an echo of a nonce the machine issued AFTER the pause was heard.
 */

export const STREAM_SAMPLE_RATE = 16_000;
/** One uplink unit is 40 ms of audio: one Opus frame of 640 samples. */
export const UNIT_MS = 40;
export const UNIT_SAMPLES = 640;
/** One downlink unit every 200 ms. */
export const TICK_MS = 200;
/** One downlink unit holds up to this many 40 ms frames of audio. */
export const FRAMES_PER_TICK = TICK_MS / UNIT_MS;
/** A turn ends here whatever the voice is doing (the design's endpointer cap). */
export const TURN_MAX_MS = 120_000;
/** A stream ends after two hours and the browser opens another. */
export const STREAM_MAX_MS = 2 * 60 * 60 * 1000;
/** The longest transcript the browser will reassemble; far above 120 s of speech. */
export const WORDS_MAX_CHARS = 16_384;
/** The nonce echo must arrive this soon after the machine could have sent the send. */
export const PROOF_WINDOW_MS = 1_000;
/** No uplink unit for this long and the phone is treated as gone. */
export const SILENT_PHONE_MS = 5_000;

/** One downlink audio area is 200 ms of audio: this many samples at 16 kHz. */
export const REPLY_AUDIO_SAMPLES = (STREAM_SAMPLE_RATE * TICK_MS) / 1000;

// ─── the link classes ─────────────────────────────────────────────────────────────────────────────────────────────

/** The link class the phone chose: `clean` (LAN / wifi) or `a` (a slow link, 256 kbps). Class B has no machine stream. */
export const LinkClassSchema = z.enum(['clean', 'a']);
export type LinkClass = z.infer<typeof LinkClassSchema>;

/** A unit has one fixed size per class: constant-bitrate Opus packets plus a zero-padded slot for control or snapshot. */
export interface ClassUnitSizes {
  /** The Opus bitrate, bits per second. */
  readonly bitrate: number;
  /** Uplink, every {@link UNIT_MS}: the Opus packet bytes (one 40 ms packet), then the control slot bytes. */
  readonly upOpusBytes: number;
  readonly upSlotBytes: number;
  /** Downlink, every {@link TICK_MS}: the Opus area (up to five 40 ms packets), then the snapshot slot (its count and lengths ride there). */
  readonly downOpusBytes: number;
  readonly downSlotBytes: number;
}

export const CLASS_UNIT_SIZES: Readonly<Record<LinkClass, ClassUnitSizes>> = {
  clean: { bitrate: 32_000, upOpusBytes: 160, upSlotBytes: 64, downOpusBytes: 800, downSlotBytes: 1_024 },
  a: { bitrate: 16_000, upOpusBytes: 80, upSlotBytes: 32, downOpusBytes: 400, downSlotBytes: 512 },
};

/** The whole uplink unit of a class: its Opus bytes then its control slot. */
export const uplinkUnitBytesOf = (linkClass: LinkClass): number =>
  CLASS_UNIT_SIZES[linkClass].upOpusBytes + CLASS_UNIT_SIZES[linkClass].upSlotBytes;

/** The whole downlink unit of a class: its audio area then its snapshot slot. */
export const downlinkUnitBytesOf = (linkClass: LinkClass): number =>
  CLASS_UNIT_SIZES[linkClass].downOpusBytes + CLASS_UNIT_SIZES[linkClass].downSlotBytes;

/** The longest snapshot JSON a class's slot holds (its 2-byte length excluded). */
export const snapshotJsonMaxOf = (linkClass: LinkClass): number => CLASS_UNIT_SIZES[linkClass].downSlotBytes - 2;

/** One 200 ms downlink unit holds at most this many 40 ms packets: its samples and its packet count must agree. */
const DOWNLINK_PACKETS_MAX = FRAMES_PER_TICK;

/** The one audio codec of a stream. */
export const StreamCodecSchema = z.literal('opus');
export type StreamCodec = z.infer<typeof StreamCodecSchema>;

/** How much reply audio may wait in the socket before synthesis pauses: 2 s of downlink units of the class (back-pressure, no kernel edit). */
export const backlogLimitBytesOf = (linkClass: LinkClass): number => (2_000 / TICK_MS) * downlinkUnitBytesOf(linkClass);

/** A class switch happens only on this timer boundary, never at a turn's end (PLAN §3.3). */
export const CLASS_SWITCH_MS = 10_000;
/** After a hand-off to the phone, the machine stream is reopened only after this long on a better link. */
export const REOPEN_AFTER_MS = 60_000;
/** One `speak` frame is exactly this many bytes of text (JSON, padded with spaces), whatever it says. */
export const SPEAK_FRAME_BYTES = 1_024;
/** The most lines the machine holds waiting to be spoken; one more is refused, and the device reads that one itself. */
export const SPEAK_QUEUE_MAX = 16;
/** The largest line id: a frame is sized with it, so a line that fits fits at any id. */
export const SPEAK_ID_MAX = 2_147_483_647;

/** The nonce the machine issues in every downlink unit: 8 random bytes, as 16 lowercase hex characters. */
export const NONCE_PATTERN = /^[0-9a-f]{16}$/u;
const NONCE_BYTES = 8;

/** How long a silence ends a turn. "Normal" is the design's 1.5 s; the others are tuned by unit 5's numbers. */
export const PAUSE_STYLES = { quick: 1_000, normal: 1_500, thinker: 2_500 } as const;
export const PauseStyleSchema = z.enum(['quick', 'normal', 'thinker']);
export type PauseStyle = z.infer<typeof PauseStyleSchema>;

/**
 * The pause a stream uses when its start names no style. Voice mode (`chat`) answers sooner: 1.0 s, 0.5 s off every turn (the
 * conversation plan's decision D1). Talk to test and dictation keep the design's 1.5 s. A style the start names always wins.
 */
export const defaultPauseStyle = (purpose: 'test' | 'chat' | 'dictate'): PauseStyle =>
  purpose === 'chat' ? 'quick' : 'normal';

/** Whether the person wants the machine to speak the reply (its Kokoro voice). Absent: the stream carries no audio down. */
export const ReplyRequestSchema = z.literal('machine');

/** One voice-mode session's name: URL-safe, short enough that `<session>:on` fits a send id. */
export const VoiceSessionSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/u);

/**
 * The one message the machine sends when voice mode is entered, so the ferret switches the grammar of `instructions/voice.md`
 * on for this conversation. It carries no words of the person's.
 */
export const VOICE_ENTRY_MESSAGE =
  '(voice mode on) Do not open with an acknowledgement or a line before you start: reply once with something real. I am listening and not looking at the screen: keep every spoken line short, never read out code, tables, long lists or paths, and when you point at something visual say "I\'ve put it in our chat".';

/**
 * How long a chat's entry claim (the machine's) stands without being renewed, and how often a holder renews it: a tab or phone
 * that is still in voice mode renews well inside the lease, one that is gone lapses, and the next voice mode tells the ferret afresh.
 */
export const ENTRY_LEASE_MS = 180_000;
export const ENTRY_RENEW_MS = 60_000;

/** The send id of a session's entry message: stable for the session, so a reconnect sends it again as the same message. */
export const entrySendId = (session: string): string => `voice-on:${session}`;

/**
 * The one message the machine sends when voice mode stops, so the ferret stops writing `<voice>` lines and answers in normal
 * text. Like the entry it carries no words of the person's. It is sent at once (a held message would need a mailbox change), so it
 * tells the ferret plainly that it needs no reply of its own.
 */
export const VOICE_EXIT_MESSAGE =
  '(voice mode off) Voice mode is over: stop writing <voice> lines and answer in normal text from now on. No reply is needed to this message.';

/**
 * How long a stream that was lost (not ended by the person) is waited for before the ferret is told voice mode is off: the
 * device reopens the same session inside this, and then nothing was said. Well inside {@link ENTRY_LEASE_MS}.
 */
export const EXIT_GRACE_MS = 30_000;

/** The send id of a session's exit message: stable for the session, so it is never a second message. */
export const exitSendId = (session: string): string => `voice-off:${session}`;

/** What a phone's own voice mode asks of the machine (`POST /v1/voice/entry`): tell this ferret once, under this session. */
export const VoiceEntryRequestSchema = z.strictObject({
  ferretId: z.string().min(1).max(128),
  session: VoiceSessionSchema,
});
export type VoiceEntryRequest = z.infer<typeof VoiceEntryRequestSchema>;

/** `sent`: this call told the ferret. False when another tab, device or engine already holds the chat's claim, or the send was refused. */
export interface VoiceEntryResult {
  readonly sent: boolean;
}

/** The first record of a stream, as one text frame. Anything else first is a protocol error. */
const StartBase = {
  t: z.literal('start'),
  v: z.literal(2),
  codec: StreamCodecSchema,
  class: LinkClassSchema,
} as const;

export const StreamStartSchema = z.discriminatedUnion('purpose', [
  /** Live words only: nothing is sent to a ferret (Settings › Voice › Talk to test). */
  z.strictObject({
    ...StartBase,
    purpose: z.literal('test'),
    style: PauseStyleSchema.optional(),
    reply: ReplyRequestSchema.optional(),
  }),
  /** Voice mode: each finished turn is sent to this ferret as the person's own message. */
  z.strictObject({
    ...StartBase,
    purpose: z.literal('chat'),
    ferretId: z.string().min(1).max(128),
    /**
     * Names this voice-mode session, minted once when the person turns voice mode on and kept across reconnects. OPTIONAL
     * (additive): a client that does not send it gets the stream it always had, with no entry message. With it, the machine
     * sends the one entry message under an id made from it, unless another tab or device already holds this chat's claim.
     */
    session: VoiceSessionSchema.optional(),
    style: PauseStyleSchema.optional(),
    reply: ReplyRequestSchema.optional(),
  }),
  /**
   * Dictation on the machine (V-6a): live words, then the final text once for the whole take, then the stream ends. Nothing is sent
   * to a ferret. Stop is the device muting; the machine ends the stream itself once the text has all gone down. `style` and `reply`
   * are declared absent (never accepted) so the fields read as `undefined` on every start, and a client that sends one is refused.
   */
  z.strictObject({
    ...StartBase,
    purpose: z.literal('dictate'),
    style: z.undefined().optional(),
    reply: z.undefined().optional(),
  }),
]);
export type StreamStart = z.infer<typeof StreamStartSchema>;

/** What the uplink's one optional control says. `end` is the person leaving voice mode. */
export const CONTROLS = { none: 0, muted: 1, unmuted: 2, end: 3 } as const;
export type StreamControl = keyof typeof CONTROLS;
const CONTROL_NAMES = Object.fromEntries(Object.entries(CONTROLS).map(([name, code]) => [code, name])) as Record<
  number,
  StreamControl
>;

/** Raised for a unit that does not parse: the stream is closed with a protocol error (4400), never repaired. */
export class StreamProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StreamProtocolError';
  }
}

export interface UplinkUnit {
  /** One 40 ms Opus packet, at most the class's Opus area; empty only in the unit that says `end`. */
  readonly packet: Uint8Array;
  readonly control: StreamControl;
  /** The newest nonce this device has seen, or `undefined` before the first downlink unit. */
  readonly echo: string | undefined;
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

function bytesOf(hex: string): Uint8Array {
  const out = new Uint8Array(NONCE_BYTES);
  for (let index = 0; index < NONCE_BYTES; index += 1)
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return out;
}

/** The control slot's layout: control, the echoed nonce, then the packet's real length (2 bytes, big endian). */
const ECHO_AT = 1;
const LENGTH_AT = ECHO_AT + NONCE_BYTES;
const SLOT_USED = LENGTH_AT + 2;

/** One uplink unit of a class: the Opus area (the packet, zero padded), then the control slot. */
export function encodeUplinkUnit(linkClass: LinkClass, unit: UplinkUnit): Uint8Array {
  const sizes = CLASS_UNIT_SIZES[linkClass];
  if (unit.packet.length > sizes.upOpusBytes) throw new StreamProtocolError('an uplink packet is larger than its unit');
  const out = new Uint8Array(uplinkUnitBytesOf(linkClass));
  out.set(unit.packet, 0);
  out[sizes.upOpusBytes] = CONTROLS[unit.control];
  if (unit.echo !== undefined) {
    if (!NONCE_PATTERN.test(unit.echo)) throw new StreamProtocolError('a nonce is 16 hexadecimal characters');
    out.set(bytesOf(unit.echo), sizes.upOpusBytes + ECHO_AT);
  }
  new DataView(out.buffer).setUint16(sizes.upOpusBytes + LENGTH_AT, unit.packet.length);
  return out;
}

const ZERO_ECHO = '0000000000000000';

export function decodeUplinkUnit(linkClass: LinkClass, bytes: Uint8Array): UplinkUnit {
  const sizes = CLASS_UNIT_SIZES[linkClass];
  if (bytes.byteLength !== uplinkUnitBytesOf(linkClass))
    throw new StreamProtocolError('an uplink unit is the wrong size');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const control = CONTROL_NAMES[bytes[sizes.upOpusBytes] ?? -1];
  if (control === undefined) throw new StreamProtocolError('an uplink control is not one the stream defines');
  const length = view.getUint16(sizes.upOpusBytes + LENGTH_AT);
  if (length > sizes.upOpusBytes) throw new StreamProtocolError('an uplink packet is larger than its unit');
  for (let index = length; index < sizes.upOpusBytes; index += 1)
    if (bytes[index] !== 0) throw new StreamProtocolError('an uplink packet area is not zero padded');
  for (let index = sizes.upOpusBytes + SLOT_USED; index < bytes.byteLength; index += 1)
    if (bytes[index] !== 0) throw new StreamProtocolError('an uplink control slot is not zero padded');
  const echo = hexOf(bytes.subarray(sizes.upOpusBytes + ECHO_AT, sizes.upOpusBytes + ECHO_AT + NONCE_BYTES));
  return { packet: bytes.slice(0, length), control, echo: echo === ZERO_ECHO ? undefined : echo };
}

/** What the machine is doing for this stream. */
export const StreamStateSchema = z.enum(['loading', 'listening', 'hearing', 'working', 'muted']);
export type StreamState = z.infer<typeof StreamStateSchema>;

/** One piece of a turn's words. A transcript longer than a unit arrives over consecutive ticks at rising offsets. */
export const WordsFragmentSchema = z.strictObject({
  turn: z.number().int().nonnegative(),
  rev: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  total: z.number().int().nonnegative().max(WORDS_MAX_CHARS),
  text: z.string(),
  final: z.boolean(),
});
export type WordsFragment = z.infer<typeof WordsFragmentSchema>;

/** The most a kept turn's words hold: 4 KiB of UTF-8 BYTES (PLAN §3.5); one entry per (device, ferret), the newer replaces the older. */
export const KEPT_WORDS_MAX_BYTES = 4_096;

const utf8 = new TextEncoder();
/** A string's length in UTF-8 bytes: what the kept-words cap counts (UTF-16 units would let CJK text through at 3× the cap). */
export const utf8Bytes = (text: string): number => utf8.encode(text).byteLength;

/**
 * One piece of kept words, offered back in a snapshot. Like {@link WordsFragmentSchema}, the whole never rides in one slot:
 * a transcript longer than a unit arrives over consecutive units at rising offsets. `total` counts characters (UTF-16 units),
 * and the whole is at most {@link KEPT_WORDS_MAX_BYTES} bytes, so it is never more characters than that.
 */
export const KeptFragmentSchema = z.strictObject({
  /** The stream that heard the words: Send and Drop name it with the turn, so words of another stream are never acted on. */
  streamId: z.string().min(1).max(64),
  turn: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  total: z.number().int().positive().max(KEPT_WORDS_MAX_BYTES),
  text: z.string(),
});
export type KeptFragment = z.infer<typeof KeptFragmentSchema>;

/** How the last turn ended, kept in every unit until the next turn starts so a lost unit loses nothing. */
export const TurnOutcomeSchema = z.strictObject({
  turn: z.number().int().nonnegative(),
  outcome: z.enum(['sent', 'heard', 'dropped', 'cancelled', 'failed']),
  /** Only a `sent` turn: the stable send id (`<streamId>:<turn>`). */
  sendId: z.string().min(1).max(160).optional(),
  /** Only a turn that did not send: why (`no_words`, `phone_silent`, `engine_behind`, `engine_timeout`, `send_refused`, …). */
  code: z.string().min(1).max(64).optional(),
});
export type TurnOutcome = z.infer<typeof TurnOutcomeSchema>;

/** Where the machine's reply voice is: `loading` while it loads, `ready`, or `absent` (not installed, or it would not start). */
export const ReplyStateSchema = z.enum(['loading', 'ready', 'absent']);
export type ReplyState = z.infer<typeof ReplyStateSchema>;

/**
 * What the audio slot of THIS unit holds: `samples` valid samples of line `id` (the rest of the slot is zeros). `last`
 * ends the line; `failed` (a fixed code) says the line could not be spoken, so the device reads it instead.
 */
export const ReplyAudioPartSchema = z.strictObject({
  id: z.number().int().nonnegative(),
  samples: z.number().int().nonnegative().max(REPLY_AUDIO_SAMPLES),
  last: z.boolean(),
  failed: z.string().min(1).max(64).optional(),
});
export type ReplyAudioPart = z.infer<typeof ReplyAudioPartSchema>;

/**
 * The audio of a unit may END one line and START the next (`next`): a line's last unit is rarely full, and a unit that left the
 * rest of its 200 ms empty would put a gap of up to 160 ms between two lines of one reply, since the downlink carries one unit per
 * tick. `next` is only ever the first sound of the next line (never a failure), and only after a first part that ended its line.
 * The packets are the first part's frames, then `next`'s.
 */
export const ReplyAudioSchema = ReplyAudioPartSchema.extend({ next: ReplyAudioPartSchema.optional() });
export type ReplyAudio = z.infer<typeof ReplyAudioSchema>;

/** How many frames the audio of a unit takes: its first part's, and `then`'s. */
export const framesOfAudio = (audio: ReplyAudio | undefined): number =>
  audio === undefined ? 0 : framesFor(audio.samples) + framesFor(audio.next?.samples ?? 0);

/** Where the packets of THIS downlink unit's audio are: how many, and each one's length in bytes, so the browser can cut the audio area back into packets. */
export const DownlinkPacketsSchema = z.strictObject({
  count: z.number().int().positive().max(DOWNLINK_PACKETS_MAX),
  lengths: z
    .array(z.number().int().positive().max(CLASS_UNIT_SIZES.clean.downOpusBytes))
    .min(1)
    .max(DOWNLINK_PACKETS_MAX),
});
export type DownlinkPackets = z.infer<typeof DownlinkPacketsSchema>;

/** The longest caption fragment one downlink unit carries for a line; a longer line arrives over consecutive units. */
export const LINE_CAPTION_MAX_CHARS = 256;

/** The most word starts one caption carries (a piece is a dozen words): a longer list is not sent. */
export const LINE_CAPTION_WORDS_MAX = 48;

/** The latest a word may start, in milliseconds into a line (10 minutes): the cap keeps a bad number a bad number. */
export const LINE_CAPTION_MS_MAX = 600_000;

/** The line the audio of this unit belongs to, and the next piece of what it says (a caption), so the words show as they are spoken. */
export const LineCaptionSchema = z.strictObject({
  id: z.number().int().nonnegative().max(SPEAK_ID_MAX),
  offset: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  text: z.string().max(LINE_CAPTION_MAX_CHARS),
  /**
   * Where each word of `text` starts, in milliseconds from the first sound of the LINE (estimated on the machine: the voice
   * returns no word timings). Absent when there is none. Longer than {@link LINE_CAPTION_WORDS_MAX}, or not a list of
   * whole milliseconds, it reads as absent rather than failing the unit: a timing is never worth a stream.
   */
  wordsMs: z
    .array(z.number().int().nonnegative().max(LINE_CAPTION_MS_MAX))
    .max(LINE_CAPTION_WORDS_MAX)
    .optional()
    .catch(undefined),
});
export type LineCaption = z.infer<typeof LineCaptionSchema>;

/** Words of a turn the machine could not send because the phone went silent, offered back with Send / Drop (V-5). */
export const KeptWordsSchema = z.strictObject({
  turn: z.number().int().nonnegative(),
  words: z
    .string()
    .min(1)
    .refine(words => utf8Bytes(words) <= KEPT_WORDS_MAX_BYTES, 'kept words are at most 4 KiB of UTF-8'),
  /** The stream that heard them: Send reuses `<streamId>:<turn>` as its id, so a repeat is one message. */
  streamId: z.string().min(1).max(64),
});
export type KeptWords = z.infer<typeof KeptWordsSchema>;

export const StreamSnapshotSchema = z.strictObject({
  v: z.literal(2),
  state: StreamStateSchema,
  nonce: z.string().regex(NONCE_PATTERN),
  /** The turn in progress, or the next one to start. */
  turn: z.number().int().nonnegative(),
  /**
   * The uplink unit in which the speech of turn `turn` BEGAN, counted on the phone's capture clock: the stream's units from 0, 40 ms
   * each, muted silence included (the same count as `scanned`). The page compares it with the unit it was capturing when its
   * player first sounded, so whether a turn was said over a reply is decided from the audio, never from when the news of the
   * turn arrived. Absent before the first turn, and where the machine could not place it.
   */
  began: z.number().int().nonnegative().optional(),
  words: WordsFragmentSchema.optional(),
  /** Words the machine kept because this device went silent at a send (V-5), a fragment at a time, once words are not pending. */
  kept: KeptFragmentSchema.optional(),
  last: TurnOutcomeSchema.optional(),
  /**
   * How many uplink units (40 ms each, muted silence included) the machine has received AND looked at while NO turn was open.
   * It does not move while a turn is open (that turn's outcome in `last` is the acknowledgment), so a device that is about to
   * leave can tell its last audio has been seen: nothing in flight, none waiting unseen in the machine's buffer.
   */
  scanned: z.number().int().nonnegative().optional(),
  /** Only a stream that asked for the reply voice: where it is. */
  reply: ReplyStateSchema.optional(),
  /** Only a stream that asked for the reply voice: what this unit's audio area holds, when it holds any of a line. */
  audio: ReplyAudioSchema.optional(),
  /** The packets of this unit's audio (counted and sized here, in the snapshot slot). Present exactly when the audio area holds any. */
  packets: DownlinkPacketsSchema.optional(),
  /** The line this unit's audio belongs to, with the next piece of its caption. */
  line: LineCaptionSchema.optional(),
  /** A fatal refusal: the stream closes right after this unit. Fixed sentences only; never a transcript. */
  error: z.strictObject({ code: z.string().min(1).max(64), message: z.string().min(1).max(200) }).optional(),
});
export type StreamSnapshot = z.infer<typeof StreamSnapshotSchema>;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** The unit's JSON length in bytes, so a fragment can be sized to fit. */
export const snapshotBytes = (snapshot: StreamSnapshot): number => encoder.encode(JSON.stringify(snapshot)).byteLength;

/** How many 40 ms frames `samples` valid samples of a line take (the last one is zero padded). */
export const framesFor = (samples: number): number => Math.ceil(samples / UNIT_SAMPLES);

/**
 * One downlink unit of a class: the audio area (the packets back to back, zero padded), then the snapshot slot. The snapshot
 * says where the packets are (`packets`), so the caller gives the audio and this describes it; the audio the snapshot names
 * (`audio.samples`) must be exactly what those packets hold. A packet that does not fit its area is a protocol error.
 */
export function encodeDownlinkUnit(
  linkClass: LinkClass,
  snapshot: StreamSnapshot,
  packets: readonly Uint8Array[] = [],
): Uint8Array {
  const sizes = CLASS_UNIT_SIZES[linkClass];
  const total = packets.reduce((sum, packet) => sum + packet.length, 0);
  if (packets.length > DOWNLINK_PACKETS_MAX || total > sizes.downOpusBytes)
    throw new StreamProtocolError('a downlink packet does not fit its unit');
  if (framesOfAudio(snapshot.audio) !== packets.length)
    throw new StreamProtocolError('a downlink audio area holds exactly the packets its snapshot says');
  const { packets: _described, ...rest } = snapshot;
  const described: StreamSnapshot = {
    ...rest,
    ...(packets.length === 0
      ? {}
      : { packets: { count: packets.length, lengths: packets.map(packet => packet.length) } }),
  };
  const json = encoder.encode(JSON.stringify(StreamSnapshotSchema.parse(described)));
  if (json.byteLength > snapshotJsonMaxOf(linkClass))
    throw new StreamProtocolError('a downlink snapshot does not fit its unit');
  const out = new Uint8Array(downlinkUnitBytesOf(linkClass));
  let at = 0;
  for (const packet of packets) {
    out.set(packet, at);
    at += packet.length;
  }
  new DataView(out.buffer).setUint16(sizes.downOpusBytes, json.byteLength);
  out.set(json, sizes.downOpusBytes + 2);
  return out;
}

export function decodeDownlinkUnit(
  linkClass: LinkClass,
  bytes: Uint8Array,
): { readonly snapshot: StreamSnapshot; readonly packets: readonly Uint8Array[] } {
  const sizes = CLASS_UNIT_SIZES[linkClass];
  if (bytes.byteLength !== downlinkUnitBytesOf(linkClass))
    throw new StreamProtocolError('a downlink unit is the wrong size');
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(sizes.downOpusBytes);
  if (length === 0 || length > snapshotJsonMaxOf(linkClass))
    throw new StreamProtocolError('a downlink length is past its unit');
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes.subarray(sizes.downOpusBytes + 2, sizes.downOpusBytes + 2 + length)));
  } catch {
    throw new StreamProtocolError('a downlink unit is not valid JSON');
  }
  const result = StreamSnapshotSchema.safeParse(parsed);
  if (!result.success) throw new StreamProtocolError('a downlink unit is not a snapshot');
  const snapshot = result.data;
  for (let index = sizes.downOpusBytes + 2 + length; index < bytes.byteLength; index += 1)
    if (bytes[index] !== 0) throw new StreamProtocolError('a downlink slot is not zero padded');
  const lengths = snapshot.packets?.lengths ?? [];
  if (snapshot.packets !== undefined && snapshot.packets.count !== lengths.length)
    throw new StreamProtocolError('a downlink packet count does not match its lengths');
  if (framesOfAudio(snapshot.audio) !== lengths.length)
    throw new StreamProtocolError('a downlink audio area holds exactly the packets its snapshot says');
  const packets: Uint8Array[] = [];
  let at = 0;
  for (const packetLength of lengths) {
    if (at + packetLength > sizes.downOpusBytes)
      throw new StreamProtocolError('a downlink packet is larger than its unit');
    packets.push(bytes.slice(at, at + packetLength));
    at += packetLength;
  }
  for (let index = at; index < sizes.downOpusBytes; index += 1)
    if (bytes[index] !== 0) throw new StreamProtocolError('a downlink audio area is not zero padded');
  return { snapshot, packets };
}

/**
 * Cuts a byte stream into fixed-size units. A `bytes` record is a run of an ordered stream whose boundaries are not
 * preserved, so one record may hold half a unit or three; the unit size is the only boundary there is.
 */
export class UnitAssembler {
  private held = new Uint8Array(0);
  constructor(private readonly unitBytes: number) {}

  push(bytes: Uint8Array): Uint8Array[] {
    const joined = new Uint8Array(this.held.byteLength + bytes.byteLength);
    joined.set(this.held, 0);
    joined.set(bytes, this.held.byteLength);
    const units: Uint8Array[] = [];
    let at = 0;
    for (; at + this.unitBytes <= joined.byteLength; at += this.unitBytes)
      units.push(joined.slice(at, at + this.unitBytes));
    this.held = joined.slice(at);
    return units;
  }

  /** Bytes of a unit not yet complete: non-zero at the end of a stream is a stream that ended mid-unit. */
  get pending(): number {
    return this.held.byteLength;
  }
}

/**
 * The browser's side of the fragments: the words of one `(turn, rev)`, rebuilt from consecutive ticks. A newer revision
 * replaces the older at once; a fragment whose offset is not where the last one ended, or whose total changed, is a
 * protocol error.
 */
export class WordsAssembler {
  private key: string | undefined;
  private text = '';
  private total = 0;

  /** The whole revision once its last fragment is in, else `undefined`. */
  accept(
    fragment: WordsFragment,
  ): { readonly turn: number; readonly rev: number; readonly text: string; readonly final: boolean } | undefined {
    const key = `${fragment.turn}:${fragment.rev}`;
    if (key !== this.key) {
      if (fragment.offset !== 0) throw new StreamProtocolError('a words revision must start at offset 0');
      this.key = key;
      this.text = '';
      this.total = fragment.total;
    } else if (fragment.total !== this.total) {
      throw new StreamProtocolError('a words revision changed its total');
    }
    if (fragment.offset !== this.text.length) throw new StreamProtocolError('a words fragment is not the next one');
    this.text += fragment.text;
    if (this.text.length > this.total) throw new StreamProtocolError('a words revision is longer than its total');
    return this.text.length === this.total
      ? { turn: fragment.turn, rev: fragment.rev, text: this.text, final: fragment.final }
      : undefined;
  }
}

/**
 * Puts the pieces of kept words back together on the phone. A new turn (or a replacement entry, which starts again at offset
 * 0) replaces what was gathered; a piece that is not the next one, or a total that changed, is a protocol error. The machine
 * offers an entry once per stream, so the whole arrives once; a phone that reconnects is offered it again.
 */
export class KeptAssembler {
  private streamId: string | undefined;
  private turn: number | undefined;
  private text = '';
  private total = 0;

  /** The whole kept words once their last piece is in, else `undefined`. */
  accept(
    fragment: KeptFragment,
  ): { readonly streamId: string; readonly turn: number; readonly words: string } | undefined {
    if (fragment.offset === 0) {
      this.streamId = fragment.streamId;
      this.turn = fragment.turn;
      this.text = '';
      this.total = fragment.total;
    } else if (fragment.streamId !== this.streamId || fragment.turn !== this.turn || fragment.total !== this.total) {
      throw new StreamProtocolError('a kept-words piece does not belong to the words being gathered');
    }
    if (fragment.offset !== this.text.length) throw new StreamProtocolError('a kept-words piece is not the next one');
    this.text += fragment.text;
    if (this.text.length > this.total) throw new StreamProtocolError('kept words are longer than their total');
    return this.text.length === this.total
      ? { streamId: fragment.streamId, turn: fragment.turn, words: this.text }
      : undefined;
  }
}

/** The close codes the stream ends with. 1000 is a normal end; 44xx follow the session's own 4400 family. */
export const STREAM_CLOSES = {
  ended: { code: 1000, reason: 'voice stream ended' },
  /** The device closes one stream to open the next for the SAME voice mode (a link-class switch): not the person leaving. */
  reopening: { code: 1001, reason: 'voice stream reopening' },
  protocol: { code: 4400, reason: 'voice stream protocol error' },
  silentPhone: { code: 4408, reason: 'the device went silent' },
  busy: { code: 4429, reason: 'voice stream is busy' },
  forbidden: { code: 4403, reason: 'voice chat needs the fleet permission as well' },
  tooFast: { code: 1008, reason: 'audio arrived faster than real time' },
  overloaded: { code: 4450, reason: 'the machine could not keep up' },
  failed: { code: 1011, reason: 'speech failed on the machine' },
} as const;

/** One line for the machine to speak: the browser's id for it (it counts up from 0) and its words. */
export const SpeakFrameSchema = z.strictObject({
  t: z.literal('speak'),
  id: z.number().int().nonnegative().max(SPEAK_ID_MAX),
  text: z.string().min(1),
});
export type SpeakFrame = z.infer<typeof SpeakFrameSchema>;

const byteLength = (text: string): number => encoder.encode(text).byteLength;

/**
 * One `speak` text frame: JSON, then spaces up to exactly {@link SPEAK_FRAME_BYTES}, so the machine's relay sees one size
 * for every line. JSON ignores trailing white space, so the frame still parses as the plain record it is.
 */
export function encodeSpeakFrame(frame: SpeakFrame): string {
  const json = JSON.stringify(SpeakFrameSchema.parse(frame));
  const used = byteLength(json);
  if (used > SPEAK_FRAME_BYTES) throw new StreamProtocolError('a speak frame does not fit its size');
  return json + ' '.repeat(SPEAK_FRAME_BYTES - used);
}

export function decodeSpeakFrame(text: string): SpeakFrame {
  if (byteLength(text) !== SPEAK_FRAME_BYTES) throw new StreamProtocolError('a speak frame is the wrong size');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StreamProtocolError('a speak frame is not valid JSON');
  }
  const frame = SpeakFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('a speak frame is not one the stream defines');
  return frame.data;
}

/**
 * WHERE THE PERSON'S EARS WERE when a reply was cut off (V2): line `id` had played `samples` samples (16 kHz) of its sound, and
 * every line before it had played whole. The device is the only one that knows, so it says; the machine, which knows each
 * line's words and how long each piece of it is, turns that into the words heard. Numbers only, never audio, never words.
 */
export const SampleCutSchema = z.strictObject({
  id: z.number().int().nonnegative().max(SPEAK_ID_MAX),
  samples: z.number().int().nonnegative(),
});
export type SampleCut = z.infer<typeof SampleCutSchema>;

/**
 * The note quotes only the last {@link NOTE_HEARD_WORDS} words heard (the ferret has its own reply, so what was not heard is implied: round 10, a cut note
 * of about a fifth of its old size). Up to {@link NOTE_UNHEARD_WORDS} words not heard are still kept, only to know the reply was cut (nothing is sent when all of it was heard).
 * One more heard word than the note quotes is kept, so the note can say there was more.
 */
export const NOTE_HEARD_WORDS = 6;
export const NOTE_UNHEARD_WORDS = 30;

/**
 * THE SAME POSITION IN WORDS (V4), for a reply the DEVICE spoke in its own voice: the machine never made that sound, so it
 * cannot count samples; the device knows which words it said before the cut and says them. `heard` is the last words said,
 * `notHeard` the first words that were not. Words only, capped to the wire frame by {@link speechCutOfWords}.
 */
export const TextCutSchema = z.strictObject({
  heard: z.string().max(SPEAK_FRAME_BYTES),
  notHeard: z.string().max(SPEAK_FRAME_BYTES),
});
export type TextCut = z.infer<typeof TextCutSchema>;

/** Where the person's ears were: in samples of the machine's own sound, or in the words the device itself said. */
export const SpeechCutSchema = z.union([SampleCutSchema, TextCutSchema]);
export type SpeechCut = z.infer<typeof SpeechCutSchema>;

/**
 * The note that tells the ferret where its reply was cut off, `[cut after: "…last words heard"]`: the shape `instructions/voice.md` teaches, read back by Conversation's `readVoiceMessage`. The machine builds it
 * from either kind of cut, and a device that sends the person's words itself (the phone's own engine) builds the same note.
 */
export function noteText(heard: readonly string[]): string {
  const tail = heard.slice(-NOTE_HEARD_WORDS);
  if (tail.length === 0) return '[cut after: nothing]';
  const before = heard.length > NOTE_HEARD_WORDS ? '…' : '';
  return `[cut after: "${before}${tail.join(' ').replaceAll('"', "'")}"]`;
}

/** The bytes the two quoted strings of a text cut may use inside a frame (the rest is the frame's own JSON). */
const CUT_TEXT_BYTES = SPEAK_FRAME_BYTES - 80;
/** One word is never longer than this, so a run of long words cannot leave a frame with nothing quotable. */
const clipWord = (word: string): string => word.slice(0, 48);

/**
 * The text cut for the words said (`heard`, in order) and the words not said (`notHeard`): the newest words heard and the
 * first words not heard, as many as the note quotes and as fit one frame (the far ends are dropped first). `undefined` when
 * every word was said, because then the person was not cut off.
 */
export function speechCutOfWords(heard: readonly string[], notHeard: readonly string[]): TextCut | undefined {
  if (notHeard.length === 0) return undefined;
  let said = heard.slice(-(NOTE_HEARD_WORDS + 1)).map(clipWord);
  let unsaid = notHeard.slice(0, NOTE_UNHEARD_WORDS + 1).map(clipWord);
  const size = (): number => byteLength(JSON.stringify(said.join(' '))) + byteLength(JSON.stringify(unsaid.join(' ')));
  while (size() > CUT_TEXT_BYTES && (said.length > 0 || unsaid.length > 1)) {
    if (unsaid.length > 1 && unsaid.length >= said.length) unsaid = unsaid.slice(0, -1);
    else if (said.length > 0) said = said.slice(1);
  }
  return { heard: said.join(' '), notHeard: unsaid.join(' ') };
}

/**
 * BARGE-IN (unit 7): the person talked over the reply. The browser stops its own sound at once, and this tells the machine
 * to drop every line it has not yet spoken and to throw away the one it is making, so a long reply is not made and sent to
 * a device that has already stopped listening. It is a text frame of the same fixed size as a `speak` frame, so a relay
 * sees the same thing whichever it is.
 *
 * A hush that carries `cut` is the PERSON stopping the reply (talking over it, or "stop"): the machine then tells the ferret what
 * was heard and what was not (`daemon/lib/stream/said.ts`). Without `cut` it is only a reading being replaced, and nothing is told.
 */
export const HushFrameSchema = z.strictObject({ t: z.literal('hush'), cut: SpeechCutSchema.optional() });
export type HushFrame = z.infer<typeof HushFrameSchema>;

export function encodeHushFrame(cut?: SpeechCut): string {
  const json = JSON.stringify(HushFrameSchema.parse(cut === undefined ? { t: 'hush' } : { t: 'hush', cut }));
  const used = byteLength(json);
  if (used > SPEAK_FRAME_BYTES) throw new StreamProtocolError('a hush frame does not fit its size');
  return json + ' '.repeat(SPEAK_FRAME_BYTES - used);
}

/**
 * "Do not speak this line": a progress line that a newer one has outdated while it still waits. A line the machine already
 * began to send is not taken back (the person has heard its start); one it has not is dropped, made or not. Same fixed size
 * as every other text frame.
 */
export const DropFrameSchema = z.strictObject({
  t: z.literal('drop'),
  id: z.number().int().nonnegative().max(SPEAK_ID_MAX),
});
export type DropFrame = z.infer<typeof DropFrameSchema>;

export function encodeDropFrame(id: number): string {
  const json = JSON.stringify(DropFrameSchema.parse({ t: 'drop', id }));
  return json + ' '.repeat(SPEAK_FRAME_BYTES - byteLength(json));
}

const LineFrameSchema = z.discriminatedUnion('t', [SpeakFrameSchema, HushFrameSchema, DropFrameSchema]);

/** What a text frame after the start record can be: a line to speak, "stop speaking", or "do not speak that line". */
export function decodeLineFrame(text: string): SpeakFrame | HushFrame | DropFrame {
  if (byteLength(text) !== SPEAK_FRAME_BYTES) throw new StreamProtocolError('a speak frame is the wrong size');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StreamProtocolError('a speak frame is not valid JSON');
  }
  const frame = LineFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('a speak frame is not one the stream defines');
  return frame.data;
}

/**
 * Cuts a line into pieces that each fit one frame, at a space where it can. A `<voice>` line is one to three plain
 * sentences, so this is rare; a line that does not fit is spoken in pieces, in order, under one id each.
 */
export function fitSpeakText(text: string): string[] {
  const pieces: string[] = [];
  let rest = text.trim().replace(/\s+/gu, ' ');
  const fits = (candidate: string): boolean => {
    try {
      encodeSpeakFrame({ t: 'speak', id: SPEAK_ID_MAX, text: candidate });
      return true;
    } catch {
      return false;
    }
  };
  while (rest.length > 0) {
    if (fits(rest)) {
      pieces.push(rest);
      break;
    }
    let low = 1;
    let high = rest.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(rest.slice(0, middle))) low = middle;
      else high = middle - 1;
    }
    let cut = low;
    const space = rest.lastIndexOf(' ', cut);
    if (space > cut / 2) cut = space;
    // Never cut a surrogate pair in half.
    const edge = rest.charCodeAt(cut - 1);
    if (cut > 1 && edge >= 0xd800 && edge <= 0xdbff) cut -= 1;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return pieces.filter(piece => piece.length > 0);
}

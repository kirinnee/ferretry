import { z } from 'zod';
import { SpeakerLevelSchema, SpeakerLockRequestSchema, SpeakerSnapshotSchema } from './speaker.ts';
import { TinyLanguageSchema } from './tiny.ts';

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
/** A stream steps down to class A only after the link has failed to carry it, without a break, for this long (a flap or a short backlog never does). */
export const STEP_DOWN_AFTER_MS = 60_000;
/** One `speak` frame is exactly this many bytes of text (JSON, padded with spaces), whatever it says. */
export const SPEAK_FRAME_BYTES = 1_024;
/**
 * The most lines the machine holds waiting to be spoken; one more is refused (`queue_full`) and that line is skipped, never read by
 * another voice. 64 holds one 60 s reading (24 segments, measured) with live lines waiting too; the queue holds text only.
 */
export const SPEAK_QUEUE_MAX = 64;
/** The largest line id: a frame is sized with it, so a line that fits fits at any id. */
export const SPEAK_ID_MAX = 2_147_483_647;

/** The nonce the machine issues in every downlink unit: 8 random bytes, as 16 lowercase hex characters. */
export const NONCE_PATTERN = /^[0-9a-f]{16}$/u;
const NONCE_BYTES = 8;

/**
 * How long a silence ends a turn, per style, in ms. `done`: the quiet after which the turn is decoded and, if its words read as
 * finished, sent. `hold`: how long words that read as unfinished ("…dinner is") wait for the person to carry on; speech inside it
 * joins them into ONE message, and past it they are sent as they are.
 */
export const PAUSE_STYLES = {
  quick: { done: 500, hold: 3_000 },
  normal: { done: 1_000, hold: 3_000 },
  thinker: { done: 1_500, hold: 4_000 },
} as const;
export const PauseStyleSchema = z.enum(['quick', 'normal', 'thinker']);
export type PauseStyle = z.infer<typeof PauseStyleSchema>;

/**
 * The pause a stream uses when its start names no style. Voice mode (`chat`) answers sooner: Quick, 0.5 s for a finished sentence
 * (it holds an unfinished one longer). Talk to test and dictation use Normal. A style the start names always wins.
 */
export const defaultPauseStyle = (purpose: 'test' | 'chat' | 'dictate'): PauseStyle =>
  purpose === 'chat' ? 'quick' : 'normal';

/**
 * Whether the person wants the machine to speak the reply (its Kokoro voice). Absent: the stream carries no audio down.
 * `machine_anyway`: also when it was measured too slow to speak without holes (the person's own choice).
 */
export const ReplyRequestSchema = z.enum(['machine', 'machine_anyway']);

/** One voice-mode session's name: URL-safe, short enough that `<session>:on` fits a send id. */
export const VoiceSessionSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/u);

/** The first record of a stream, as one text frame. Anything else first is a protocol error. */
const StartBase = {
  t: z.literal('start'),
  v: z.literal(2),
  codec: StreamCodecSchema,
  class: LinkClassSchema,
  /**
   * OPTIONAL (additive, review 3361): this device speaks the AUDIO TIMELINE — it reads `began` in a snapshot and marks each uplink
   * unit captured while its reply was heard (`heard`). The machine sends `began` only to a device that says so, since an older
   * page refuses a snapshot key it does not know; to one that does not, the stream is the one it always had.
   */
  timeline: z.literal(1).optional(),
  /**
   * OPTIONAL (additive): this device reads `behind` in a snapshot (a turn that is being decided late). The machine sends the mark only
   * to a device that says so, since an older page refuses a snapshot key it does not know; to one that does not, the stream is the one
   * it always had.
   */
  behind: z.literal(1).optional(),
  /**
   * OPTIONAL (additive): the language this person speaks, when TinyASR has it (`tiny.ts`), or `other`: TinyASR hears one language and never guesses
   * which. Absent is English. A machine that does not know the key never gets it (the voice contract hash, as for `speakerLevel`).
   */
  language: z.union([TinyLanguageSchema, z.literal('other')]).optional(),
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
    /**
     * OPTIONAL (additive): speaker lock (`speaker.ts`), `on` or `off`. A page that sends it reads `speaker` in snapshots; one
     * that does not gets none (the lock still runs, on).
     */
    speaker: SpeakerLockRequestSchema.optional(),
    /**
     * OPTIONAL (additive): how strict the lock is (`speaker.ts`); absent is `normal`. The page sends it only when it is not `normal`.
     * A machine that does not know the key would refuse this whole record, but it never gets one: the key is inside the voice contract
     * hash, so a page that has it and a machine that does not never open a stream (see `stream-version-guard.test.ts`).
     */
    speakerLevel: SpeakerLevelSchema.optional(),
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

/** How much real sound the microphone keeps while it is LOCAL ONLY, sent on top of real time when a barge-in fires (600 ms). */
export const PRE_ROLL_UNITS = 600 / UNIT_MS;
/**
 * The uplink's pre-roll mark (1: a released, kept unit). A schema so the mark is in the voice contract hash: a daemon that does
 * not know the byte refuses it, so a page that sends it must never open its stream.
 */
export const UplinkPreRollSchema = z.union([z.literal(0), z.literal(1)]);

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
  /**
   * The device's reply was HEARD while this unit was captured (only a device that declared `timeline`): evidence of playback on the
   * phone's own clock, so the machine never has to place a turn against the reply by when its sound arrived (review 3361).
   */
  readonly heard?: boolean;
  /** This unit was kept while the microphone was LOCAL ONLY and is sent now, on top of real time (a barge-in's {@link PRE_ROLL_UNITS}). */
  readonly preRoll?: boolean;
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

function bytesOf(hex: string): Uint8Array {
  const out = new Uint8Array(NONCE_BYTES);
  for (let index = 0; index < NONCE_BYTES; index += 1)
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return out;
}

/** The control slot's layout: control, the echoed nonce, the packet's real length (2 bytes, big endian), `heard` (0 or 1), then `preRoll` (0 or 1). */
const ECHO_AT = 1;
const LENGTH_AT = ECHO_AT + NONCE_BYTES;
const HEARD_AT = LENGTH_AT + 2;
const PRE_ROLL_AT = HEARD_AT + 1;
const SLOT_USED = PRE_ROLL_AT + 1;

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
  if (unit.heard === true) out[sizes.upOpusBytes + HEARD_AT] = 1;
  if (unit.preRoll === true) out[sizes.upOpusBytes + PRE_ROLL_AT] = 1;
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
  const heard = bytes[sizes.upOpusBytes + HEARD_AT];
  if (heard !== 0 && heard !== 1) throw new StreamProtocolError('an uplink heard mark is 0 or 1');
  const preRoll = UplinkPreRollSchema.safeParse(bytes[sizes.upOpusBytes + PRE_ROLL_AT]);
  if (!preRoll.success) throw new StreamProtocolError('an uplink pre-roll mark is 0 or 1');
  for (let index = sizes.upOpusBytes + SLOT_USED; index < bytes.byteLength; index += 1)
    if (bytes[index] !== 0) throw new StreamProtocolError('an uplink control slot is not zero padded');
  const echo = hexOf(bytes.subarray(sizes.upOpusBytes + ECHO_AT, sizes.upOpusBytes + ECHO_AT + NONCE_BYTES));
  const unit = { packet: bytes.slice(0, length), control, echo: echo === ZERO_ECHO ? undefined : echo };
  return { ...unit, ...(heard === 1 ? { heard: true } : {}), ...(preRoll.data === 1 ? { preRoll: true } : {}) };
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
  /** Only a `sent` turn: the stable send id (`<streamId>-<turn>`). */
  sendId: z.string().min(1).max(160).optional(),
  /** Only a turn that did not send: why (`no_words`, `phone_silent`, `engine_behind`, `engine_timeout`, `send_refused`, …). */
  code: z.string().min(1).max(64).optional(),
  /** Only a turn dropped as the reply's own words (`echo`): the machine kept its words, so "That was me" can send them. */
  claimable: z.literal(true).optional(),
});
export type TurnOutcome = z.infer<typeof TurnOutcomeSchema>;

/** Where the machine's reply voice is: `loading` while it loads, `ready`, or `absent` (not installed, or it would not start). */
export const ReplyStateSchema = z.enum(['loading', 'ready', 'absent']);
export type ReplyState = z.infer<typeof ReplyStateSchema>;

/**
 * Why the machine's reply voice does not speak, said beside `absent`: none is installed, one is being installed (it speaks as soon as it is
 * there), it was measured too slow to speak without holes, or it did not start. Beside `loading` it is what is known SO FAR: a voice being
 * installed, or an old "too slow" that is being measured again right now, so a device with a line to say need not wait for the answer.
 */
export const ReplyWhySchema = z.enum(['not_installed', 'installing', 'too_slow', 'not_started', 'no_memory']);
export type ReplyWhy = z.infer<typeof ReplyWhySchema>;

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
  /** The stream that heard them: Send reuses `<streamId>-<turn>` as its id, so a repeat is one message. */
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
  /**
   * Only to a page that sent `behind: 1` in its start record: more than 2 s of the open turn's sound has not been looked at yet, or
   * the turn's final decode has run more than 2 s. The turn is late, not lost: it is still sent once the machine catches up. Absent
   * when the machine is not behind.
   */
  behind: z.literal(true).optional(),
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
  /** Beside `reply`: why it does not speak. */
  replyWhy: ReplyWhySchema.optional(),
  /** Only a stream that asked for the reply voice: what this unit's audio area holds, when it holds any of a line. */
  audio: ReplyAudioSchema.optional(),
  /** The packets of this unit's audio (counted and sized here, in the snapshot slot). Present exactly when the audio area holds any. */
  packets: DownlinkPacketsSchema.optional(),
  /** The line this unit's audio belongs to, with the next piece of its caption. */
  line: LineCaptionSchema.optional(),
  /** Speaker lock (`speaker.ts`): only to a chat page that sent `speaker` in its start record. */
  speaker: SpeakerSnapshotSchema.optional(),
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
  /** Not enough memory: the page says the sentence and does NOT open the stream again by itself. */
  noRoom: { code: 4413, reason: 'not enough memory for voice' },
  failed: { code: 1011, reason: 'speech failed on the machine' },
} as const;

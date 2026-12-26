import { SPEAK_FRAME_BYTES, StreamProtocolError } from './stream.ts';
import {
  type ClaimFrame,
  ClaimFrameSchema,
  type InterruptedFrame,
  InterruptedFrameSchema,
  type LevelFrame,
  LevelFrameSchema,
  type SpeakerFrame,
  SpeakerFrameSchema,
} from './speaker.ts';

/** The speaker frames as text frames (`speaker.ts` owns the schemas; this file joins them to the stream's fixed frame size). */
const encoder = new TextEncoder();

const pad = (json: string): string => json + ' '.repeat(SPEAK_FRAME_BYTES - encoder.encode(json).byteLength);

export function encodeSpeakerFrame(frame: SpeakerFrame): string {
  return pad(JSON.stringify(SpeakerFrameSchema.parse(frame)));
}

/** The "That was me" frame, padded to the same fixed size as the speaker answer. */
export function encodeClaimFrame(frame: ClaimFrame): string {
  return pad(JSON.stringify(ClaimFrameSchema.parse(frame)));
}

/** The parsed JSON of a text frame whose `t` is `kind`, or `undefined` when it is another kind of frame. A wrong size is a protocol error. */
function ofKind(text: string, kind: string, name: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if ((parsed as { t?: unknown } | null)?.t !== kind) return undefined;
  if (encoder.encode(text).byteLength !== SPEAK_FRAME_BYTES)
    throw new StreamProtocolError(`a ${name} frame is the wrong size`);
  return parsed;
}

/** A speaker frame, or `undefined` when the text frame is another kind (a line frame). A malformed speaker frame is a protocol error. */
export function decodeSpeakerFrame(text: string): SpeakerFrame | undefined {
  const parsed = ofKind(text, 'speaker', 'speaker');
  if (parsed === undefined) return undefined;
  const frame = SpeakerFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('a speaker frame is not one the stream defines');
  return frame.data;
}

/** A claim frame, or `undefined` when the text frame is another kind. A malformed claim frame is a protocol error. */
export function decodeClaimFrame(text: string): ClaimFrame | undefined {
  const parsed = ofKind(text, 'claim', 'claim');
  if (parsed === undefined) return undefined;
  const frame = ClaimFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('a claim frame is not one the stream defines');
  return frame.data;
}

/** The "count this strictness from now on" frame, padded to the same fixed size as the others. */
export function encodeLevelFrame(frame: LevelFrame): string {
  return pad(JSON.stringify(LevelFrameSchema.parse(frame)));
}

/** A level frame, or `undefined` when the text frame is another kind. A malformed one is a protocol error. */
export function decodeLevelFrame(text: string): LevelFrame | undefined {
  const parsed = ofKind(text, 'level', 'level');
  if (parsed === undefined) return undefined;
  const frame = LevelFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('a level frame is not one the stream defines');
  return frame.data;
}

/** The "the page interrupted the work" frame, padded to the same fixed size as the others. */
export function encodeInterruptedFrame(frame: InterruptedFrame): string {
  return pad(JSON.stringify(InterruptedFrameSchema.parse(frame)));
}

/** An interrupted frame, or `undefined` when the text frame is another kind. A malformed one is a protocol error. */
export function decodeInterruptedFrame(text: string): InterruptedFrame | undefined {
  const parsed = ofKind(text, 'interrupted', 'interrupted');
  if (parsed === undefined) return undefined;
  const frame = InterruptedFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('an interrupted frame is not one the stream defines');
  return frame.data;
}

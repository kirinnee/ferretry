import { SPEAK_FRAME_BYTES, StreamProtocolError } from './stream.ts';
import { type SpeakerFrame, SpeakerFrameSchema } from './speaker.ts';

/** The speaker answer as a text frame (`speaker.ts` owns the schema; this file joins it to the stream's fixed frame size). */
const encoder = new TextEncoder();

export function encodeSpeakerFrame(frame: SpeakerFrame): string {
  const json = JSON.stringify(SpeakerFrameSchema.parse(frame));
  return json + ' '.repeat(SPEAK_FRAME_BYTES - encoder.encode(json).byteLength);
}

/** A speaker frame, or `undefined` when the text frame is another kind (a line frame). A malformed speaker frame is a protocol error. */
export function decodeSpeakerFrame(text: string): SpeakerFrame | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if ((parsed as { t?: unknown } | null)?.t !== 'speaker') return undefined;
  if (encoder.encode(text).byteLength !== SPEAK_FRAME_BYTES)
    throw new StreamProtocolError('a speaker frame is the wrong size');
  const frame = SpeakerFrameSchema.safeParse(parsed);
  if (!frame.success) throw new StreamProtocolError('a speaker frame is not one the stream defines');
  return frame.data;
}

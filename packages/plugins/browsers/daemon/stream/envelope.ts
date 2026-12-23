import { BROWSER_MAX_PAGE_ID_LENGTH, BROWSER_SCALE_STEP, BrowserScaleSchema } from '../../contract/index.ts';
import { type PictureLayout, withPictureLayout } from '../../contract/wire/picture-layout.ts';

/** ASCII "FYBF" — Ferretry browser frame. */
export const FRAME_ENVELOPE_MAGIC: readonly number[] = [0x46, 0x59, 0x42, 0x46];
export const FRAME_ENVELOPE_VERSION = 1;
export const FRAME_ENVELOPE_HEADER_BYTES = 7;
/** Version 2 is version 1 with one byte after the page-id length: the scale the pixels were drawn at, in quarters. */
export const FRAME_ENVELOPE_SCALED_VERSION = 2;
export const FRAME_ENVELOPE_SCALED_HEADER_BYTES = 8;
/** A single JPEG frame larger than this is a bug upstream, never a viewport. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

const MAX_PAGE_ID_BYTES = 0xffff;

/**
 * Browser frame envelope v1 — one binary message, so identity and pixels can never be reordered
 * independently:
 *
 *   bytes 0..3   ASCII magic "FYBF"
 *   byte  4      version 1
 *   bytes 5..6   unsigned big-endian UTF-8 page-id byte length
 *   next N bytes UTF-8 opaque page id
 *   remainder    JPEG bytes
 * The message boundary supplies the JPEG length.
 *
 * Version 2 is the same with ONE byte after the page-id length (so the page id starts at byte 8): the scale the pixels were
 * drawn at, times 4 (a sharp phone screen), so a viewer sizes the picture in CSS pixels truthfully. A frame at scale 1 is
 * still version 1, byte for byte, so a viewer that predates scale never sees a version it does not know.
 *
 * The layout size the picture was taken at (`layout`, CSS pixels) is written INTO the JPEG as a comment segment
 * (`contract/wire/picture-layout.ts`), not into the header: no version, no hello, and a viewer that does not read it shows the picture as ever.
 */
export type FrameEnvelopeResult =
  | { readonly ok: true; readonly value: Uint8Array }
  | { readonly ok: false; readonly message: string };

export function encodeFrameEnvelope(
  pageId: string,
  pictureBytes: Uint8Array,
  scale = 1,
  layout?: PictureLayout,
): FrameEnvelopeResult {
  if (pageId.length === 0) return { ok: false, message: 'pageId must not be empty' };
  if (pageId.length > BROWSER_MAX_PAGE_ID_LENGTH) return { ok: false, message: 'pageId is too long' };
  if (pictureBytes.byteLength === 0) return { ok: false, message: 'frame must not be empty' };
  if (pictureBytes.byteLength > MAX_FRAME_BYTES) return { ok: false, message: 'frame exceeds the byte ceiling' };

  const jpegBytes = layout === undefined ? pictureBytes : withPictureLayout(pictureBytes, layout);
  const pageIdBytes = new TextEncoder().encode(pageId);
  if (pageIdBytes.byteLength > MAX_PAGE_ID_BYTES) return { ok: false, message: 'pageId is too long' };

  // Only a scale the contract allows above 1 is written; anything else is a frame at 1, which stays version 1.
  const quarters = BrowserScaleSchema.safeParse(scale).success ? Math.round(scale / BROWSER_SCALE_STEP) : 0;
  const scaled = quarters > 1 / BROWSER_SCALE_STEP;
  const header = scaled ? FRAME_ENVELOPE_SCALED_HEADER_BYTES : FRAME_ENVELOPE_HEADER_BYTES;
  const envelope = new Uint8Array(header + pageIdBytes.byteLength + jpegBytes.byteLength);
  envelope.set(FRAME_ENVELOPE_MAGIC, 0);
  envelope[4] = scaled ? FRAME_ENVELOPE_SCALED_VERSION : FRAME_ENVELOPE_VERSION;
  // The view is scoped to this envelope's own bytes: the buffer may be larger than the array when a
  // caller hands us a pooled allocation, and writing at absolute offset 5 would then corrupt it.
  new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength).setUint16(5, pageIdBytes.byteLength, false);
  if (scaled) envelope[7] = quarters;
  envelope.set(pageIdBytes, header);
  envelope.set(jpegBytes, header + pageIdBytes.byteLength);
  return { ok: true, value: envelope };
}

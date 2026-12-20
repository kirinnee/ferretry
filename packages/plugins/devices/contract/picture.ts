/**
 * A phone's picture on the viewer's stream, as the byte stream a §14 stream session carries (the browser's rules, spelled for
 * a phone: the layout is `browsers/contract/wire/stream.ts` without its page id, because a phone stream is one phone).
 *
 * A picture is a JPEG, usually larger than the ~48 KiB one relay record carries, and a session gives no reassembly, so each
 * picture is cut into self-delimiting chunks. A daemon stream DROPS a backed-up binary frame whole rather than queue it, so
 * a lost chunk leaves a hole at a chunk boundary, never inside one: the reader sees the next offset disagree, discards that
 * picture, and waits for the next offset-0 chunk, which is the newest picture sent again under a new serial.
 *
 *   byte 0       chunk version 1
 *   bytes 1..4   serial, unsigned big-endian
 *   bytes 5..6   width in pixels · bytes 7..8 height in pixels
 *   bytes 9..12  whole picture length · bytes 13..16 this chunk's offset · bytes 17..20 this chunk's length
 *   remainder    that many picture bytes
 */
export const PICTURE_CHUNK_VERSION = 1;
export const PICTURE_CHUNK_HEADER_BYTES = 21;
/** Raw bytes one relayed `data` record carries (the session layer's budget, as the browser stream uses it). */
export const PICTURE_RECORD_BYTES = 49_101;
const MAX_SERIAL = 0xffff_ffff;

/** One picture as the chunks that carry it, each at most `recordBytes` long. Total: a picture that cannot be sent yields none. */
export function encodePictureChunks(
  serial: number,
  width: number,
  height: number,
  jpeg: Uint8Array,
  recordBytes: number = PICTURE_RECORD_BYTES,
): readonly Uint8Array[] {
  const room = Math.floor(recordBytes) - PICTURE_CHUNK_HEADER_BYTES;
  if (!Number.isInteger(serial) || serial < 0 || serial > MAX_SERIAL || room < 1 || jpeg.length === 0) return [];
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < jpeg.length; offset += room) {
    const part = jpeg.subarray(offset, offset + room);
    const chunk = new Uint8Array(PICTURE_CHUNK_HEADER_BYTES + part.length);
    const view = new DataView(chunk.buffer);
    chunk[0] = PICTURE_CHUNK_VERSION;
    view.setUint32(1, serial, false);
    view.setUint16(5, width, false);
    view.setUint16(7, height, false);
    view.setUint32(9, jpeg.length, false);
    view.setUint32(13, offset, false);
    view.setUint32(17, part.length, false);
    chunk.set(part, PICTURE_CHUNK_HEADER_BYTES);
    chunks.push(chunk);
  }
  return chunks;
}

/** The next serial after `serial`, wrapping inside four bytes. */
export const nextPictureSerial = (serial: number): number => (serial >= MAX_SERIAL ? 0 : serial + 1);

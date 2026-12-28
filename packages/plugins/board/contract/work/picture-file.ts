/**
 * WHAT A PICTURE FILE OF A DESIGN IS, AND WHETHER ALL OF IT IS THERE (pure). A browser calls a picture loaded as soon as it knows its size and draws
 * nothing, or half of it, when the rest is missing: the reader sees an empty box, and no word says so. `fy` and the daemon ask here before a picture
 * is taken.
 */
import type { DesignPicture } from './design.ts';

/** What a stored picture is, read from its bytes: a name or a word of the sender's is never believed. */
export const pictureTypeOf = (bytes: Uint8Array): DesignPicture['type'] | undefined => {
  const starts = (...head: readonly number[]): boolean => head.every((byte, at) => bytes[at] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && [0x57, 0x45, 0x42, 0x50].every((byte, at) => bytes[8 + at] === byte))
    return 'webp';
  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).replace(/^\uFEFF/u, '');
  return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/iu.test(head)
    ? 'svg'
    : undefined;
};

const CRC = Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
const crcOf = (bytes: Uint8Array): number => {
  let value = 0xffffffff;
  for (const byte of bytes) value = (CRC[(value ^ byte) & 0xff] ?? 0) ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
};
const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Its head comes first, and every part is as long as it says and adds up, up to the end mark, with a part that holds the picture. */
const wholePng = (bytes: Uint8Array): boolean => {
  const view = viewOf(bytes);
  let drawn = false;
  for (let at = 8; at + 12 <= bytes.length; ) {
    const end = at + 8 + view.getUint32(at);
    if (end + 4 > bytes.length || crcOf(bytes.subarray(at + 4, end)) !== view.getUint32(end)) return false;
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (at === 8 && name !== 'IHDR') return false;
    if (name === 'IEND') return drawn;
    if (name === 'IDAT') drawn = true;
    at = end + 4;
  }
  return false;
};

/** Walked part by part: the small preview a camera puts in front has an end mark of its own, and it is not the end of the picture. */
const wholeJpeg = (bytes: Uint8Array): boolean => {
  const view = viewOf(bytes);
  let drawn = false;
  for (let at = 2; at + 1 < bytes.length; ) {
    if (bytes[at] !== 0xff) return false;
    const mark = bytes[at + 1] ?? 0;
    // A mark may be filled up with more of its first byte.
    if (mark === 0xff) {
      at += 1;
      continue;
    }
    if (mark === 0xd9) return drawn;
    if (at + 4 > bytes.length) return false;
    at += 2 + view.getUint16(at + 2);
    if (mark !== 0xda) continue;
    drawn = true;
    // The picture itself: a 0 behind the byte makes it a value, and D0 to D7 are steps inside it.
    while (at + 1 < bytes.length) {
      const next = bytes[at + 1] ?? 0;
      if (bytes[at] === 0xff && next !== 0 && next !== 0xff && (next < 0xd0 || next > 0xd7)) break;
      at += 1;
    }
  }
  return false;
};

const wholeGif = (bytes: Uint8Array): boolean => {
  const table = (flags = 0): number => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let drawn = false;
  for (let at = 13 + table(bytes[10]); at < bytes.length; ) {
    const kind = bytes[at];
    if (kind === 0x3b) return drawn;
    if (kind === 0x2c) {
      drawn = true;
      at += 11 + table(bytes[at + 9]);
    } else if (kind === 0x21) at += 2;
    else return false;
    // Blocks, each behind its length, up to an empty one.
    while ((bytes[at] ?? 0) > 0) at += 1 + (bytes[at] ?? 0);
    at += 1;
  }
  return false;
};

/** All that its head counts is there, and so is each part inside, with one that holds the picture or a step of it. */
const wholeWebp = (bytes: Uint8Array): boolean => {
  const view = viewOf(bytes);
  const end = bytes.length < 12 ? 0 : 8 + view.getUint32(4, true);
  if (end > bytes.length) return false;
  let drawn = false;
  for (let at = 12; at + 8 <= end; ) {
    const length = view.getUint32(at + 4, true);
    if (at + 8 + length > end) return false;
    if (/^(?:VP8[ L]|ANMF)$/u.test(String.fromCharCode(...bytes.subarray(at, at + 4)))) drawn = true;
    // An odd part is filled up with one byte.
    at += 8 + length + (length % 2);
  }
  return drawn;
};

/** Why a file is not taken as a picture of a design, or `undefined`. An SVG that is not whole is not drawn, and its reader sees its text instead. */
export const pictureFault = (bytes: Uint8Array): string | undefined => {
  switch (pictureTypeOf(bytes)) {
    case undefined:
      return 'this file is no picture a design can show: use png, jpeg, webp, gif or svg';
    case 'png':
      return wholePng(bytes) ? undefined : CUT;
    case 'jpeg':
      return wholeJpeg(bytes) ? undefined : CUT;
    case 'gif':
      return wholeGif(bytes) ? undefined : CUT;
    case 'webp':
      return wholeWebp(bytes) ? undefined : CUT;
    default:
      return undefined;
  }
};
const CUT = 'this picture is cut off or damaged: make it again';

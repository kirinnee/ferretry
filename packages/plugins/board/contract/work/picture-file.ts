/**
 * WHAT A PICTURE FILE IS, AND WHETHER ALL OF IT IS THERE (pure). A name or a word of the sender's is never believed: only the bytes. A browser calls a
 * picture drawn as soon as it knows its size, also when the rest of the file is missing, so a page cannot tell: `fy` and the daemon ask here, before a
 * version is written.
 *
 * It looks at the parts of a file, not at the picture in them: a file whose parts are all whole but whose picture data is wrong is drawn as noise or as
 * nothing. Every length is the file's own word, so each is held against the bytes that are left, and every step goes forward.
 */
export type PictureKind = 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';

const byteAt = (bytes: Uint8Array, at: number): number => bytes[at] ?? -1;
const wordAt = (bytes: Uint8Array, at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export const pictureTypeOf = (bytes: Uint8Array): PictureKind | undefined => {
  const starts = (...head: readonly number[]): boolean => head.every((byte, at) => bytes[at] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (wordAt(bytes, 0) === 'RIFF' && wordAt(bytes, 8) === 'WEBP') return 'webp';
  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).replace(/^\uFEFF/u, '');
  return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>/]/iu.test(head)
    ? 'svg'
    : undefined;
};

const CRC = Uint32Array.from({ length: 256 }, (_, byte) => {
  let word = byte;
  for (let bit = 0; bit < 8; bit += 1) word = word & 1 ? 0xedb88320 ^ (word >>> 1) : word >>> 1;
  return word;
});
const crcOf = (bytes: Uint8Array): number => {
  let word = 0xffffffff;
  for (const byte of bytes) word = (CRC[(word ^ byte) & 0xff] ?? 0) ^ (word >>> 8);
  return (word ^ 0xffffffff) >>> 0;
};

/** Every part with its own checksum, the head first, picture data in one of them, and the part that ends it. */
const pngIsWhole = (bytes: Uint8Array): boolean => {
  const view = viewOf(bytes);
  let data = false;
  for (let at = 8; at + 12 <= bytes.length; ) {
    const size = view.getUint32(at);
    if (size > bytes.length - at - 12) return false;
    const name = wordAt(bytes, at + 4);
    if (at === 8 && name !== 'IHDR') return false;
    if (crcOf(bytes.subarray(at + 4, at + 8 + size)) !== view.getUint32(at + 8 + size)) return false;
    if (name === 'IDAT' && size > 0) data = true;
    if (name === 'IEND') return data;
    at += 12 + size;
  }
  return false;
};

/**
 * The end mark behind the picture's own data. A photo often holds a small picture of itself in its head, with an end mark of its own: the parts of the
 * head are stepped over by their length. What stands after the end is nobody's business: phones write more there.
 */
const jpegIsWhole = (bytes: Uint8Array): boolean => {
  let data = false;
  for (let at = 2; at + 1 < bytes.length; ) {
    const mark = byteAt(bytes, at + 1);
    if (byteAt(bytes, at) !== 0xff || (data && mark === 0)) {
      if (!data) return false;
      at += 1;
    } else if (mark === 0xff) at += 1;
    else if (mark === 0xd9) return data;
    else if (mark === 0x01 || (mark >= 0xd0 && mark <= 0xd7)) at += 2;
    else {
      const size = (byteAt(bytes, at + 2) << 8) | byteAt(bytes, at + 3);
      if (size < 2 || size > bytes.length - at - 2) return false;
      if (mark === 0xda) data = true;
      at += 2 + size;
    }
  }
  return false;
};

/** As long as its head says, part by part, a picture among them. An odd part is filled up with one byte, which the last one may leave out. */
const webpIsWhole = (bytes: Uint8Array): boolean => {
  const view = viewOf(bytes);
  if (bytes.length < 12) return false;
  const end = 8 + view.getUint32(4, true);
  let data = false;
  let at = 12;
  while (at < end && at + 8 <= bytes.length) {
    const size = view.getUint32(at + 4, true);
    if (size > bytes.length - at - 8) return false;
    if (size > 0 && ['VP8 ', 'VP8L', 'ANMF'].includes(wordAt(bytes, at))) data = true;
    at += 8 + size + (size % 2);
  }
  return data && at >= end;
};

/** Behind the blocks of a part, each of which says how long it is; the length of the file when none ends it. */
const behindBlocks = (bytes: Uint8Array, from: number): number => {
  let at = from;
  while (at < bytes.length) {
    const size = byteAt(bytes, at);
    at += 1 + size;
    if (size === 0) return at;
  }
  return bytes.length;
};
const coloursAt = (bytes: Uint8Array, at: number): number => {
  const flags = byteAt(bytes, at);
  return flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0;
};
const gifIsWhole = (bytes: Uint8Array): boolean => {
  if (bytes.length < 13) return false;
  let data = false;
  let at = 13 + coloursAt(bytes, 10);
  while (at < bytes.length) {
    const mark = byteAt(bytes, at);
    if (mark === 0x3b) return data;
    if (mark === 0x21) at = behindBlocks(bytes, at + 2);
    else if (mark === 0x2c && at + 10 < bytes.length) {
      data = true;
      at = behindBlocks(bytes, at + 11 + coloursAt(bytes, at + 9));
    } else return false;
  }
  return false;
};

const IS_WHOLE: Readonly<Record<PictureKind, (bytes: Uint8Array) => boolean>> = {
  png: pngIsWhole,
  jpeg: jpegIsWhole,
  webp: webpIsWhole,
  gif: gifIsWhole,
  // Text: one that cannot be drawn stands on its page by its letters.
  svg: () => true,
};

/** Why nobody may be asked about this file, as the end of a sentence that names it; `undefined`: it is a picture, and all of it is there. */
export const pictureFault = (bytes: Uint8Array): string | undefined => {
  const kind = pictureTypeOf(bytes);
  if (kind === undefined) return 'is no picture a design can show: use png, jpeg, webp, gif or svg';
  return IS_WHOLE[kind](bytes) ? undefined : 'is cut off or damaged: make it again';
};

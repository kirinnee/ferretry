/**
 * WHAT A FILE IS, AS A PICTURE, read from its own bytes and never from its name: one of five kinds, and how large it is DRAWN. Nothing is
 * decoded: a picture of a few kilobytes can unfold to gigabytes, so its size is known before anything that draws it is given the bytes.
 *
 * The daemon asks before it hands a stranger's file on, and the app asks again before it draws one, so both read it here.
 */

export type PictureType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/svg+xml';

/** The most a picture file may weigh. */
export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
/** The most a picture may be when drawn: 40 million points are 160 MB in the browser's memory. */
export const MAX_PICTURE_PIXELS = 40_000_000;

export type PictureRead =
  | { readonly kind: 'picture'; readonly type: PictureType; readonly width?: number; readonly height?: number }
  /** One of the five kinds, but it would be larger than {@link MAX_PICTURE_PIXELS} when drawn. */
  | { readonly kind: 'too_large_to_draw' }
  /** None of the five kinds, or one whose size cannot be read. */
  | { readonly kind: 'unknown' };

interface Raster {
  readonly type: Exclude<PictureType, 'image/svg+xml'>;
  readonly width: number;
  readonly height: number;
}

/** A path whose name is one of the five kinds. Only what is OFFERED: the bytes decide what is drawn. */
export const isPicturePath = (path: string): boolean => /\.(?:png|jpe?g|gif|webp|svg)$/iu.test(path);

const says = (bytes: Uint8Array, at: number, text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) if (bytes[at + index] !== text.charCodeAt(index)) return false;
  return true;
};

/** A JPEG says its size in its frame header, after any number of other parts: each is stepped over by the length it states. */
function jpegSize(view: DataView): { readonly width: number; readonly height: number } | undefined {
  let at = 2;
  while (at + 9 < view.byteLength) {
    if (view.getUint8(at) !== 0xff) return undefined;
    const mark = view.getUint8(at + 1);
    // Fill bytes before a mark, and the marks that stand alone.
    if (mark === 0xff) at += 1;
    else if (mark === 0x01 || (mark >= 0xd0 && mark <= 0xd8)) at += 2;
    else if (mark === 0xd9 || mark === 0xda) return undefined;
    else if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc)
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    else {
      const length = view.getUint16(at + 2);
      if (length < 2) return undefined;
      at += 2 + length;
    }
  }
  return undefined;
}

function webpSize(bytes: Uint8Array, view: DataView): { readonly width: number; readonly height: number } | undefined {
  if (view.byteLength < 30) return undefined;
  const three = (at: number): number => view.getUint16(at, true) | (view.getUint8(at + 2) << 16);
  if (says(bytes, 12, 'VP8X')) return { width: three(24) + 1, height: three(27) + 1 };
  if (says(bytes, 12, 'VP8L')) {
    if (view.getUint8(20) !== 0x2f) return undefined;
    const packed = view.getUint32(21, true);
    return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
  }
  if (says(bytes, 12, 'VP8 ')) {
    if (view.getUint8(23) !== 0x9d || view.getUint8(24) !== 0x01 || view.getUint8(25) !== 0x2a) return undefined;
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  return undefined;
}

function rasterOf(bytes: Uint8Array): Raster | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 10) return undefined;
  if (view.getUint8(0) === 0x89 && says(bytes, 1, 'PNG\r\n\u001a\n'))
    return view.byteLength >= 24 && says(bytes, 12, 'IHDR')
      ? { type: 'image/png', width: view.getUint32(16), height: view.getUint32(20) }
      : undefined;
  if (says(bytes, 0, 'GIF87a') || says(bytes, 0, 'GIF89a'))
    return { type: 'image/gif', width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (view.getUint8(0) === 0xff && view.getUint8(1) === 0xd8) {
    const size = jpegSize(view);
    return size === undefined ? undefined : { type: 'image/jpeg', ...size };
  }
  if (says(bytes, 0, 'RIFF') && says(bytes, 8, 'WEBP')) {
    const size = webpSize(bytes, view);
    return size === undefined ? undefined : { type: 'image/webp', ...size };
  }
  return undefined;
}

/** A picture written into a drawing. Its first bytes are enough: the size stands there (a JPEG's within these, or it counts as unknown). */
const WRITTEN_IN = /data:image\/(?:png|jpe?g|gif|webp)[^,"'<>]{0,64};base64,([A-Za-z0-9+/\s]{16,87380})/giu;

/** Every byte as one character: enough to find a drawing's own words, which are plain letters, and it never fails. */
const letters = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes);

/** The opening tag of a drawing, after the things that may stand before it (a mark of order, the XML line, comments, a doctype). */
function svgTag(text: string): string | undefined {
  let rest = text.replace(/^\u00ef\u00bb\u00bf/u, '').trimStart();
  for (;;) {
    const close = rest.startsWith('<?')
      ? '?>'
      : rest.startsWith('<!--')
        ? '-->'
        : /^<!doctype\s+svg/iu.test(rest)
          ? '>'
          : '';
    if (close === '') break;
    const end = rest.indexOf(close);
    if (end < 0) return undefined;
    rest = rest.slice(end + close.length).trimStart();
  }
  return /^<svg(?=[\s>/])[^>]{0,4096}>?/u.exec(rest)?.[0];
}

/** A length of the drawing's own (`width="1200"`, `1200px`); another unit or a share of the page says no size. */
const lengthOf = (tag: string, name: string): number | undefined => {
  const said = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9]{1,9}(?:\\.[0-9]{1,9})?)(?:px)?\\s*["']`, 'u').exec(
    tag,
  )?.[1];
  return said === undefined ? undefined : Number(said);
};

function svgOf(bytes: Uint8Array): PictureRead {
  const text = letters(bytes);
  const tag = svgTag(text);
  if (tag === undefined) return { kind: 'unknown' };
  const width = lengthOf(tag, 'width');
  const height = lengthOf(tag, 'height');
  let points = (width ?? 0) * (height ?? 0);
  for (const [, written = ''] of text.matchAll(WRITTEN_IN)) {
    const inner = rasterOf(Uint8Array.from(atob(whole(written)), letter => letter.charCodeAt(0)));
    if (inner !== undefined) points += inner.width * inner.height;
  }
  if (points > MAX_PICTURE_PIXELS) return { kind: 'too_large_to_draw' };
  return {
    kind: 'picture',
    type: 'image/svg+xml',
    ...(width === undefined || height === undefined ? {} : { width, height }),
  };
}

/** Base64 without its white space, cut to whole groups of four: what `atob` takes. */
const whole = (written: string): string => {
  const plain = written.replace(/\s+/gu, '');
  return plain.slice(0, plain.length - (plain.length % 4));
};

export function readPicture(bytes: Uint8Array): PictureRead {
  const raster = rasterOf(bytes);
  if (raster === undefined) return svgOf(bytes);
  if (raster.width === 0 || raster.height === 0) return { kind: 'unknown' };
  return raster.width * raster.height > MAX_PICTURE_PIXELS
    ? { kind: 'too_large_to_draw' }
    : { kind: 'picture', ...raster };
}

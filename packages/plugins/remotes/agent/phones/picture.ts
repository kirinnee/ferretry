import { DRIVER_PICTURE_MAX_BYTES, DRIVER_PICTURE_MAX_PIXELS, MAX_PICTURE_BYTES } from '../../contract/index.ts';

/**
 * A DRIVER'S PNG BECOMES THE CHANNEL'S JPEG, on the worker, with Bun's own image codec (`Bun.Image`: statically linked into the
 * pinned Bun, so the compiled `fyw` needs nothing beside it). The bytes come from whatever is on a phone, so before any decoder sees a
 * byte this reads the PNG's own header (signature, then the first chunk's width and height) and refuses a picture that is not a PNG,
 * is over the byte cap, has a side of 0 or more than 8192, or holds more pixels than the contract allows; the decoder is then given the
 * same pixel cap, and only ONE decode runs at a time in this process. A picture that fails is one sentence, never a throw: the
 * link and the other phones go on. NOTE FOR THE REVIEW: phone bytes are decoded inside the process that holds the device key.
 */

interface Converted {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
}
export type Conversion =
  | { readonly ok: true; readonly value: Converted }
  | { readonly ok: false; readonly sentence: string };

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const MAX_SIDE = 8192;
/** The qualities Bun steps down through to fit the cap (it tries `quality`, then up to five lower ones). */
const QUALITY = 70;
/** Halving the picture is the last resort when the lowest quality is still over the cap. */
const MAX_HALVINGS = 2;

/** The size the PNG's header names, or why it is refused. Reads 24 bytes and nothing else. */
export function pngSize(png: Uint8Array): { width: number; height: number } | string {
  if (png.length > DRIVER_PICTURE_MAX_BYTES) return 'The screen picture is larger than this worker will read.';
  if (png.length < 33 || SIGNATURE.some((byte, at) => png[at] !== byte)) return 'The phone did not give a PNG picture.';
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunk = String.fromCharCode(png[12] ?? 0, png[13] ?? 0, png[14] ?? 0, png[15] ?? 0);
  if (view.getUint32(8, false) !== 13 || chunk !== 'IHDR') return 'The phone gave a picture with no header.';
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE)
    return 'The phone gave a picture of a size this worker will not draw.';
  if (width * height > DRIVER_PICTURE_MAX_PIXELS)
    return 'The phone gave a picture with more pixels than this worker will decode.';
  return { width, height };
}

interface ImageLike {
  jpeg(options: { quality: number; maxBytes: number }): ImageLike;
  resize(width: number, height: number, options: { fit: 'inside' }): ImageLike;
  bytes(): Promise<Uint8Array>;
}
type ImageClass = new (input: Uint8Array, options: { maxPixels: number }) => ImageLike;

/** One decode at a time: a second picture waits for the first, so memory never holds two decodes at once. */
let turn: Promise<unknown> = Promise.resolve();
const one = <T>(work: () => Promise<T>): Promise<T> => {
  const next = turn.then(work, work);
  turn = next.catch(() => undefined);
  return next;
};

export function toJpeg(
  png: Uint8Array,
  image: ImageClass = (Bun as unknown as { Image: ImageClass }).Image,
): Promise<Conversion> {
  const size = pngSize(png);
  if (typeof size === 'string') return Promise.resolve({ ok: false, sentence: size });
  return one(async (): Promise<Conversion> => {
    try {
      let width = size.width;
      let height = size.height;
      for (let halvings = 0; halvings <= MAX_HALVINGS; halvings += 1) {
        const source = new image(png, { maxPixels: DRIVER_PICTURE_MAX_PIXELS });
        const jpeg = await (halvings === 0
          ? source.jpeg({ quality: QUALITY, maxBytes: MAX_PICTURE_BYTES })
          : source.resize(width, height, { fit: 'inside' }).jpeg({ quality: QUALITY, maxBytes: MAX_PICTURE_BYTES })
        ).bytes();
        if (jpeg.length <= MAX_PICTURE_BYTES && jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[2] === 0xff)
          return { ok: true, value: { jpeg, width: size.width, height: size.height } };
        width = Math.max(1, Math.floor(width / 2));
        height = Math.max(1, Math.floor(height / 2));
      }
      return { ok: false, sentence: 'The screen picture could not be made small enough to send.' };
    } catch {
      return { ok: false, sentence: 'The screen picture could not be read: it may be cut off or damaged.' };
    }
  });
}

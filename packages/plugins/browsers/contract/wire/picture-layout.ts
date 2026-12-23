/**
 * THE LAYOUT SIZE A PICTURE WAS TAKEN AT, written into the picture itself.
 *
 * A person presses where they SEE a thing, and the daemon lays the press out in the page as it is NOW. When the page's size changes
 * (a ferret's `resize`, another screen, this screen's own new box) the picture on screen is still the old one for a moment, and a
 * press counted with the new size lands somewhere else. So every picture says the size, in CSS pixels, that its page was laid out at
 * when it was taken, and a pointer input says the size of the picture it was made over: the viewer counts with the picture that is
 * REALLY painted, and the daemon drops an input whose size is not the page's now (as it does for a page id), never moving it.
 *
 * The size travels as a JPEG comment segment right after the start-of-image marker:
 *
 *   FF D8                  start of image
 *   FF FE 00 09            comment segment, 9 bytes long counting the two length bytes
 *   66 79 6C               ASCII "fyl"
 *   w w h h                width and height, unsigned big-endian
 *   ...                    the picture as it was
 *
 * A comment is skipped by every JPEG decoder, so a viewer that predates this shows the picture exactly as before, and a viewer that
 * knows it needs no new envelope version, hello or capability: an older daemon simply never writes one, and a picture with none says
 * "size unknown", which is how it was counted before.
 */

export interface PictureLayout {
  readonly width: number;
  readonly height: number;
}

const SEGMENT = [0xff, 0xfe, 0x00, 0x09, 0x66, 0x79, 0x6c] as const;
/** What the segment adds to a picture. */
const SEGMENT_BYTES = 11;
const MAX_SIDE = 0xffff;

const isSide = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= MAX_SIDE;

/** Whether `layout` can be written: both sides whole CSS pixels that fit two bytes. */
export const isPictureLayout = (layout: PictureLayout): boolean => isSide(layout.width) && isSide(layout.height);

const startsPicture = (bytes: Uint8Array): boolean => bytes.byteLength > 2 && bytes[0] === 0xff && bytes[1] === 0xd8;

/** The layout size a screen names in a pointer input (`{ width, height }`), or undefined when it names none or something unusable. */
export const pictureLayoutOf = (value: unknown): PictureLayout | undefined => {
  if (value === null || typeof value !== 'object') return undefined;
  const { width, height } = value as { readonly width?: unknown; readonly height?: unknown };
  if (typeof width !== 'number' || typeof height !== 'number') return undefined;
  const layout = { width, height };
  return isPictureLayout(layout) ? layout : undefined;
};

/**
 * The picture with its layout size written in, as a new array. A picture that is not a JPEG, or a size that cannot be written, comes
 * back unchanged: a frame is never lost over a label.
 */
export const withPictureLayout = (jpeg: Uint8Array, layout: PictureLayout): Uint8Array => {
  if (!startsPicture(jpeg) || !isPictureLayout(layout)) return jpeg;
  const written = new Uint8Array(jpeg.byteLength + SEGMENT_BYTES);
  written.set(jpeg.subarray(0, 2), 0);
  written.set(SEGMENT, 2);
  const view = new DataView(written.buffer);
  view.setUint16(9, layout.width, false);
  view.setUint16(11, layout.height, false);
  written.set(jpeg.subarray(2), 2 + SEGMENT_BYTES);
  return written;
};

/** The layout size a picture says it was taken at; undefined when it says none (an older daemon) or says something unusable. */
export const readPictureLayout = (jpeg: Uint8Array): PictureLayout | undefined => {
  if (!startsPicture(jpeg) || jpeg.byteLength < 2 + SEGMENT_BYTES) return undefined;
  for (let index = 0; index < SEGMENT.length; index += 1) if (jpeg[2 + index] !== SEGMENT[index]) return undefined;
  const view = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  const layout = { width: view.getUint16(9, false), height: view.getUint16(11, false) };
  return isPictureLayout(layout) ? layout : undefined;
};

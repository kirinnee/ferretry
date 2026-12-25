/**
 * HOW LARGE A BUILT-IN PICTURE BECOMES. A few thousand bytes can unpack to a picture of a billion pixels, in the process the app shares with
 * the frame. The size stands at the start of the file and is read there, before the browser is given it. A picture that moves unpacks again
 * for every step, so there is none: a face moves things with CSS.
 */
const text = (bytes: string, from: number, length: number): string => bytes.slice(from, from + length);
const big = (bytes: string, from: number): number => bytes.charCodeAt(from) * 256 + bytes.charCodeAt(from + 1);
const little = (bytes: string, from: number): number => bytes.charCodeAt(from + 1) * 256 + bytes.charCodeAt(from);

const png = (bytes: string): number =>
  text(bytes, 12, 4) === 'IHDR' && !bytes.includes('acTL')
    ? (big(bytes, 16) * 65_536 + big(bytes, 18)) * (big(bytes, 20) * 65_536 + big(bytes, 22))
    : Number.NaN;

const jpeg = (bytes: string): number => {
  for (let at = 2; bytes.charCodeAt(at) === 0xff; at += 2 + big(bytes, at + 2)) {
    const marker = bytes.charCodeAt(at + 1);
    // Extra bytes of 0xff may stand before a marker. Taken for one, they would lead to a size that is not the picture's.
    if (
      !(marker >= 0xc0 && marker <= 0xcf) &&
      ![0xdb, 0xdd, 0xfe].includes(marker) &&
      !(marker >= 0xe0 && marker <= 0xef)
    )
      return Number.NaN;
    // The start of a frame in all its kinds; the three between them are tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return big(bytes, at + 5) * big(bytes, at + 7);
  }
  return Number.NaN;
};

const webp = (bytes: string): number => {
  const kind = text(bytes, 12, 4);
  if (kind === 'VP8 ') return (little(bytes, 26) % 16_384) * (little(bytes, 28) % 16_384);
  if (kind === 'VP8L') {
    const [a = 0, b = 0, c = 0, d = 0] = Array.from(text(bytes, 21, 4), letter => letter.charCodeAt(0));
    return (1 + a + (b % 64) * 256) * (1 + Math.floor(b / 64) + c * 4 + (d % 16) * 1_024);
  }
  // The long form says the size of the whole canvas, and in its second bit that it moves.
  const moves = Math.floor(bytes.charCodeAt(20) / 2) % 2 === 1;
  if (kind !== 'VP8X' || moves) return Number.NaN;
  const three = (from: number): number => 1 + little(bytes, from) + bytes.charCodeAt(from + 2) * 65_536;
  return three(24) * three(27);
};

/** The pixels of a `data:` picture, or null: it cannot be read, or it moves. */
export const pixelsOf = (source: string): number | null => {
  let bytes: string;
  try {
    bytes = atob(source.slice(source.indexOf(',') + 1));
  } catch {
    return null;
  }
  // By what stands in the file, as the browser does, never by what the address calls it.
  let pixels = Number.NaN;
  if (text(bytes, 1, 3) === 'PNG') pixels = png(bytes);
  else if (big(bytes, 0) === 0xffd8) pixels = jpeg(bytes);
  else if (text(bytes, 0, 4) === 'RIFF') pixels = webp(bytes);
  return Number.isFinite(pixels) && pixels > 0 ? pixels : null;
};

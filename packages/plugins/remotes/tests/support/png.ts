import { crc32, deflateSync } from 'node:zlib';

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};
const join = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/**
 * A real PNG of `width` x `height`, 8-bit RGB. `look` is the pixel's colour so two calls can make two different screens;
 * `noise` fills it with hard-to-compress values (a photo's worth), which is what makes a PNG large.
 */
export function png(
  width: number,
  height: number,
  options: { readonly color?: readonly [number, number, number]; readonly noise?: boolean } = {},
): Uint8Array {
  const [r, g, b] = options.color ?? [40, 120, 200];
  const row = width * 3 + 1;
  const raw = new Uint8Array(row * height);
  let seed = 12345;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * row + 1 + x * 3;
      if (options.noise === true) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const base = 128 + 100 * Math.sin(x / 90) * Math.cos(y / 130);
        raw[at] = Math.max(0, Math.min(255, base + ((seed >> 16) & 31) - 16));
        raw[at + 1] = Math.max(0, Math.min(255, base / 2 + ((seed >> 8) & 31)));
        raw[at + 2] = Math.max(0, Math.min(255, 255 - base + ((seed >> 4) & 31)));
      } else {
        raw[at] = r;
        raw[at + 1] = g;
        raw[at + 2] = b;
      }
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 2;
  return join([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array()),
  ]);
}

/** A PNG whose header CLAIMS a size it does not have: a decompression bomb's front, a few dozen bytes. */
export function pngClaiming(width: number, height: number): Uint8Array {
  const real = png(2, 2);
  const view = new DataView(real.buffer, real.byteOffset);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return real;
}

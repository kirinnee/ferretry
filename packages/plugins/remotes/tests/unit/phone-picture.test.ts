import { describe, expect, test } from 'bun:test';
import { pngSize, toJpeg } from '../../agent/phones/picture.ts';
import { DRIVER_PICTURE_MAX_BYTES, MAX_PICTURE_BYTES } from '../../contract/index.ts';
import { png, pngClaiming } from '../support/png.ts';

const isJpeg = (bytes: Uint8Array): boolean => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

describe('a picture from a phone becomes the channel’s JPEG', () => {
  test('a real PNG is a JPEG of the same shape, inside the cap', async () => {
    const made = await toJpeg(png(120, 240));
    expect(made.ok && isJpeg(made.value.jpeg)).toBe(true);
    expect(made.ok && [made.value.width, made.value.height]).toEqual([120, 240]);
  });

  test('a 1440 x 3120 screen full of photographs fits under 1 MiB (the PNG itself is ~12 MB)', async () => {
    const screen = png(1440, 3120, { noise: true });
    expect(screen.length).toBeGreaterThan(8 * 1_048_576);
    const made = await toJpeg(screen);
    expect(made.ok).toBe(true);
    if (made.ok) {
      expect(made.value.jpeg.length).toBeLessThanOrEqual(MAX_PICTURE_BYTES);
      expect([made.value.width, made.value.height]).toEqual([1440, 3120]);
    }
  }, 30_000);

  test('a broken, a cut-off and a giant PNG are refused with a sentence, and the next picture still converts', async () => {
    const good = png(64, 64);
    const broken = new Uint8Array(good);
    broken.fill(0x00, 41, 49); // the compressed pixel data starts with garbage
    const cut = good.slice(0, Math.floor(good.length / 2));
    const results = [
      await toJpeg(new Uint8Array([1, 2, 3])),
      await toJpeg(new TextEncoder().encode('<html>not a picture</html>'.repeat(4))),
      await toJpeg(cut),
      await toJpeg(broken),
      await toJpeg(pngClaiming(60_000, 60_000)),
      await toJpeg(pngClaiming(8192, 8192)),
      await toJpeg(pngClaiming(0, 10)),
      await toJpeg(new Uint8Array(DRIVER_PICTURE_MAX_BYTES + 1)),
    ];
    for (const result of results.slice(0, 4)) expect(result.ok).toBe(false);
    for (const result of results.slice(4)) expect(result.ok).toBe(false);
    for (const result of results) if (!result.ok) expect(result.sentence).toMatch(/^[A-Z].*\.$/);
    // The converter is still alive for the next screen.
    expect((await toJpeg(png(16, 16))).ok).toBe(true);
  });

  test('the header is read before any decoder: size, signature and the byte cap', () => {
    expect(pngSize(png(33, 77))).toEqual({ width: 33, height: 77 });
    expect(pngSize(pngClaiming(9000, 10))).toMatch(/size/);
    expect(pngSize(pngClaiming(4096, 4096))).toMatch(/pixels/);
    expect(pngSize(new Uint8Array(40))).toMatch(/PNG/);
  });

  test('only one decode runs at a time', async () => {
    let running = 0;
    let most = 0;
    const image = class {
      constructor(readonly input: Uint8Array) {}
      jpeg() {
        return this;
      }
      resize() {
        return this;
      }
      async bytes() {
        running += 1;
        most = Math.max(most, running);
        await new Promise(done => setTimeout(done, 5));
        running -= 1;
        return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]);
      }
    };
    const screen = png(8, 8);
    const all = await Promise.all([1, 2, 3, 4].map(() => toJpeg(screen, image as never)));
    expect(all.every(result => result.ok)).toBe(true);
    expect(most).toBe(1);
  });
});

/** One viewer's picture pace: what the client message may ask (bounded), and how a viewer that fell behind slows down and recovers. */
import { describe, expect, it } from 'bun:test';
import { isPictureMode, MAX_PICTURES_A_SECOND, MIN_PICTURES_A_SECOND } from '../../../contract/wire/picture-wish.ts';
import {
  BEHIND_HOLD_MS,
  CRISP_HOLD_MS,
  ORDINARY_PICTURE_MS,
  PicturePace,
  pictureWishOfMessage,
  SLOW_PICTURE_MS,
} from '../../../daemon/stream/picture-pace.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
/** The number of a message that is a wish, and nothing for any other. */
const fpsOf = (text: string): number | undefined => {
  const wish = pictureWishOfMessage(bytes(text));
  return typeof wish === 'object' ? wish.fps : undefined;
};

describe('pictureWishOfMessage', () => {
  it('reads a mode and the pictures a second', () => {
    expect(pictureWishOfMessage(bytes('{"picture":"smooth","fps":30}'))).toEqual({ mode: 'smooth', fps: 30 });
    expect(pictureWishOfMessage(bytes('{"picture":"save","fps":5}'))).toEqual({ mode: 'save', fps: 5 });
  });
  it('reads the wish for crisp pictures in motion, and only the plain yes', () => {
    expect(pictureWishOfMessage(bytes('{"picture":"sharp","fps":15,"crisp":true}'))).toEqual({
      mode: 'sharp',
      fps: 15,
      crisp: true,
    });
    expect(pictureWishOfMessage(bytes('{"picture":"sharp","fps":15,"crisp":1}'))).toEqual({ mode: 'sharp', fps: 15 });
  });
  it('bounds the number from 5 to 30, and takes 15 when none or an odd one is given', () => {
    expect(fpsOf('{"picture":"smooth","fps":120}')).toBe(MAX_PICTURES_A_SECOND);
    expect(fpsOf('{"picture":"save","fps":1}')).toBe(MIN_PICTURES_A_SECOND);
    expect(fpsOf('{"picture":"automatic"}')).toBe(15);
    expect(fpsOf('{"picture":"sharp","fps":"fast"}')).toBe(15);
    expect(fpsOf('{"picture":"sharp","fps":12.6}')).toBe(13);
  });
  it('is not a wish when it names no known mode, is not JSON, is null or is long (every input is longer)', () => {
    expect(pictureWishOfMessage(bytes('{"fps":30}'))).toBeUndefined();
    expect(pictureWishOfMessage(bytes('not json'))).toBeUndefined();
    expect(pictureWishOfMessage(bytes('null'))).toBeUndefined();
    expect(pictureWishOfMessage(bytes(`{"picture":"smooth","fps":30,"pad":"${'x'.repeat(60)}"}`))).toBeUndefined();
  });
  it('drops a short message with a picture key and no known wish, without calling it input', () => {
    expect(pictureWishOfMessage(bytes('{"picture":"turbo","fps":30}'))).toBe('dropped');
    expect(pictureWishOfMessage(bytes('{"picture":7}'))).toBe('dropped');
  });
  it('knows the four modes', () => {
    expect(['automatic', 'sharp', 'smooth', 'save'].every(isPictureMode)).toBe(true);
    expect(isPictureMode('turbo')).toBe(false);
    expect(isPictureMode(15)).toBe(false);
  });
});

describe('PicturePace', () => {
  it('leaves a viewer that never asked to the page’s own cast', () => {
    const pace = new PicturePace();
    expect(pace.intervalMs(0)).toBe(ORDINARY_PICTURE_MS);
    expect(pace.castMs(0)).toBe(ORDINARY_PICTURE_MS);
  });
  it('waits the interval of the asked number: 30 a second is 34 ms, 5 is 200 ms', () => {
    const pace = new PicturePace();
    pace.set({ mode: 'smooth', fps: 30 });
    expect(pace.intervalMs(0)).toBe(34);
    expect(pace.castMs(0)).toBe(34);
    pace.set({ mode: 'save', fps: 5 });
    expect(pace.intervalMs(0)).toBe(200);
  });
  it('slows a viewer that fell behind to 5 a second for a while, then lets it go back', () => {
    const pace = new PicturePace();
    pace.set({ mode: 'smooth', fps: 30 });
    pace.behind(1_000);
    expect(pace.intervalMs(1_000)).toBe(SLOW_PICTURE_MS);
    expect(pace.castMs(1_500)).toBe(SLOW_PICTURE_MS);
    expect(pace.intervalMs(1_000 + BEHIND_HOLD_MS - 1)).toBe(SLOW_PICTURE_MS);
    expect(pace.intervalMs(1_000 + BEHIND_HOLD_MS)).toBe(34);
  });
  it('asks for crisp pictures in motion while the way takes them, and again only after ten quiet seconds', () => {
    const pace = new PicturePace();
    expect(pace.crisp(0)).toBe(false);
    pace.set({ mode: 'sharp', fps: 15 });
    expect(pace.crisp(0)).toBe(false);
    pace.set({ mode: 'sharp', fps: 15, crisp: true });
    expect(pace.crisp(0)).toBe(true);
    pace.behind(1_000);
    expect(pace.crisp(1_000 + BEHIND_HOLD_MS)).toBe(false);
    expect(pace.crisp(1_000 + CRISP_HOLD_MS - 1)).toBe(false);
    expect(pace.crisp(1_000 + CRISP_HOLD_MS)).toBe(true);
  });
  it('never makes Save data faster or slower than it asked, behind or not', () => {
    const pace = new PicturePace();
    pace.set({ mode: 'save', fps: 5 });
    pace.behind(0);
    expect(pace.intervalMs(10)).toBe(200);
  });
  it('does not slow a viewer that already asked for less than 5 a second would give', () => {
    const pace = new PicturePace();
    pace.set({ mode: 'automatic', fps: 5 });
    pace.behind(0);
    expect(pace.intervalMs(10)).toBe(200);
  });
});

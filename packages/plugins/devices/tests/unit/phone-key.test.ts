import { describe, expect, it } from 'bun:test';
import { phoneKey, phoneOfKey } from '../../contract/index.ts';

const phone = (id: string, name: string, worker = 'w1') => ({ id, name, worker });
const PIXEL = phone('emulator-5554', 'Pixel 8 Pro');
const WATCH = phone('00A1.B2', '⌚');

describe('the phone a %phone:<key> means', () => {
  it('is the one with that name as a word, in any case, or with that id', () => {
    expect(phoneOfKey([PIXEL, WATCH], 'pixel-8-pro')).toBe(PIXEL);
    expect(phoneOfKey([PIXEL, WATCH], 'Pixel-8-Pro')).toBe(PIXEL);
    expect(phoneOfKey([PIXEL, WATCH], 'emulator-5554')).toBe(PIXEL);
    expect(phoneOfKey([PIXEL, WATCH], 'pixel')).toBeUndefined();
  });

  it('is neither of two that share the name or the id', () => {
    const other = phone('emulator-5554', 'Pixel 8 Pro', 'w2');
    expect(phoneOfKey([PIXEL, other], 'pixel-8-pro')).toBeUndefined();
    expect(phoneOfKey([PIXEL, other], 'emulator-5554')).toBeUndefined();
  });
});

describe('how a phone is written', () => {
  it('by its name, and by its id where two share the name', () => {
    const twin = phone('emulator-5556', 'pixel 8 pro');
    expect(phoneKey([PIXEL], PIXEL)).toBe('pixel-8-pro');
    expect([PIXEL, twin].map(each => phoneKey([PIXEL, twin], each))).toEqual(['emulator-5554', 'emulator-5556']);
  });

  it('not at all when neither its name nor its id can stand in a text', () => {
    expect(phoneKey([WATCH], WATCH)).toBeUndefined();
  });

  it('a long name is cut to what a sign may hold, and ends on a letter or a digit', () => {
    const long = phone('x.1', `${'a'.repeat(63)} b`);
    expect(phoneKey([long], long)).toBe('a'.repeat(63));
  });
});

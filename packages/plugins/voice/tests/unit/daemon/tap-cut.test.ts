import { describe, expect, test } from 'bun:test';
import { TapCut } from '../../../daemon/lib/stream/tap-cut.ts';

describe('TapCut: "It\'s me" ends the open turn where the tap landed', () => {
  test('with no tap the speech ends where the detector says', () => {
    expect(new TapCut().limit(900)).toBe(900);
  });

  test('a tap in an open turn pulls the speech end back to it, never forward', () => {
    const tap = new TapCut();
    tap.mark(true, 400);
    expect(tap.limit(900)).toBe(400);
    expect(tap.limit(300)).toBe(300);
  });

  test('a tap with no turn open cuts nothing', () => {
    const tap = new TapCut();
    tap.mark(false, 400);
    expect(tap.limit(900)).toBe(900);
  });

  test('the next turn opening forgets it', () => {
    const tap = new TapCut();
    tap.mark(true, 400);
    tap.clear();
    expect(tap.limit(900)).toBe(900);
  });
});

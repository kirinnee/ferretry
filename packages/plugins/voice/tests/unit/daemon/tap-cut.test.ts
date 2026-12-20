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

describe('TapCut: a tap disowns every window of the turn it came in', () => {
  test('no tap: nothing is disowned', () => {
    expect(new TapCut().tapped).toBe(false);
  });

  test('a tap (a turn open or being embedded) disowns the windows that finish after it', () => {
    const open = new TapCut();
    open.mark(true, 400);
    expect(open.tapped).toBe(true);
    const ending = new TapCut();
    ending.mark(false, 400); // the turn already ended: its last window is still being embedded
    expect(ending.tapped).toBe(true);
  });

  test('the next turn opening forgets it', () => {
    const tap = new TapCut();
    tap.mark(true, 400);
    tap.clear();
    expect(tap.tapped).toBe(false);
  });
});

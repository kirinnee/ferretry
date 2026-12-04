/** THE COLD-OPEN CAP is derived from the link (`tests/realworld/bad-network/cap.ts`): B's cap must outlast B's transfer. */
import { describe, expect, test } from 'bun:test';
import { CLEAN, PROFILE_A, PROFILE_B } from '../../../../../scripts/test/shaper/index.ts';
import { BOARD_RESPONSE_BYTES, expectedTransferMs, loadCapMs } from '../../realworld/bad-network/cap.ts';

describe('the cold-open cap', () => {
  test('the clean control keeps the 30 s floor', () => {
    expect(loadCapMs(CLEAN)).toBe(30_000 + 0);
  });

  test('profile B: the 1,091 KiB board needs ~140 s at zero loss and ~446 s with the loss stalls, and the cap outlasts both', () => {
    const zeroLoss = expectedTransferMs({ ...PROFILE_B, loss: 0 }, BOARD_RESPONSE_BYTES);
    expect(zeroLoss / 1000).toBeGreaterThan(139);
    expect(zeroLoss / 1000).toBeLessThan(140.5);
    const expected = expectedTransferMs(PROFILE_B, BOARD_RESPONSE_BYTES);
    expect(expected / 1000).toBeGreaterThan(440);
    expect(expected / 1000).toBeLessThan(452);
    const cap = loadCapMs(PROFILE_B);
    expect(cap).toBeGreaterThan(expected);
    expect(cap).toBeGreaterThan(90_000);
    expect(Math.round(cap / 1000)).toBe(709);
  });

  test('profile A: a cap well past its ~72 s expected transfer, and past the old 90 s', () => {
    expect(expectedTransferMs(PROFILE_A, BOARD_RESPONSE_BYTES) / 1000).toBeGreaterThan(71);
    expect(loadCapMs(PROFILE_A)).toBeGreaterThan(expectedTransferMs(PROFILE_A, BOARD_RESPONSE_BYTES));
    expect(Math.round(loadCapMs(PROFILE_A) / 1000)).toBe(142);
  });

  test('a bigger response gets a longer cap, in proportion', () => {
    expect(loadCapMs(PROFILE_B, BOARD_RESPONSE_BYTES * 2)).toBeGreaterThan(loadCapMs(PROFILE_B));
  });
});

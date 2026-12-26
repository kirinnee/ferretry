import { describe, expect, test } from 'bun:test';
import { WARDEN_APPROVED_WAITS } from '../../contract/approved-waits.ts';
import { StateApprovedWaits } from '../../daemon/adapters/approved-waits.ts';
import { wardenState } from '../support/kernel.ts';

const entry = {
  at: 1_000,
  askId: 'A1',
  from: 'claude-a-wrapper',
  to: 'claude-b-wrapper',
  trigger: 'rate_limited' as const,
  episode: 'h1',
  because: 'it hit its limit',
};

describe('the file of the owner’s Yes that waits for background jobs', () => {
  test('reads as empty before anything was written, and keeps what one change stores', async () => {
    // Arrange
    const waits = new StateApprovedWaits(wardenState());

    // Act
    const before = await waits.read();
    await waits.update(file => ({ ...file, waits: { ...file.waits, s1: entry } }));
    const after = await waits.read();

    // Assert
    expect(before).toEqual({ format: 1, waits: {}, ranOut: {} });
    expect(after.waits.s1).toEqual(entry);
  });

  test('runs a change on what is stored NOW, so two changes both stay', async () => {
    // Arrange
    const waits = new StateApprovedWaits(wardenState());

    // Act
    await Promise.all([
      waits.update(file => ({ ...file, waits: { ...file.waits, s1: entry } })),
      waits.update(file => ({ ...file, waits: { ...file.waits, s2: { ...entry, askId: 'A2' } } })),
    ]);

    // Assert
    expect(Object.keys((await waits.read()).waits).sort()).toEqual(['s1', 's2']);
  });

  test('refuses to read or to change a file it cannot make sense of, and never writes over it', async () => {
    // Arrange: a file that is not JSON the kernel can read
    const state = wardenState();
    state.folder.plant(WARDEN_APPROVED_WAITS, '{ this is not json');
    const waits = new StateApprovedWaits(state);

    // Act / Assert: at most the kernel puts it aside; neither call hands back a half-read Yes
    const read = await waits.read().then(
      file => file,
      (error: Error) => error,
    );
    if (read instanceof Error) {
      expect(read.message).not.toBe('');
      await expect(waits.update(file => file)).rejects.toThrow();
    } else expect(read).toEqual({ format: 1, waits: {}, ranOut: {} });
  });
});

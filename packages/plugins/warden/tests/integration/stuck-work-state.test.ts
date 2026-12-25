import { describe, expect, it } from 'bun:test';
import { state } from '@ferretry/kernel/host';
import { WARDEN_STUCK_WORK } from '../../contract/stuck-work.ts';
import { StateStuckWork } from '../../daemon/adapters/stuck-work.ts';

const store = (fs = state.createMemoryHostFs()) =>
  new StateStuckWork(
    state.createStatePort({ home: '/test-warden-stuck', pluginId: 'warden', files: [WARDEN_STUCK_WORK], fs }),
  );

describe('the stuck-work state file', () => {
  it('reads nothing before the first look', async () => {
    expect(await store().read()).toBeUndefined();
  });

  it('keeps what was written, and replaces it whole at the next write', async () => {
    // Arrange
    const subject = store();
    const first = {
      firstLook: '2026-07-31T00:00:00.000Z',
      things: { 'task:F1': { since: '2026-07-31T00:00:00.000Z' } },
    };

    // Act
    await subject.write(first);
    const read = await subject.read();
    await subject.write({ firstLook: first.firstLook, things: {} });

    // Assert
    expect(read).toEqual(first);
    expect((await subject.read())?.things).toEqual({});
  });

  it('refuses a write the file schema does not accept', async () => {
    await expect(store().write({ firstLook: 'not a time', things: {} })).rejects.toThrow();
  });
});

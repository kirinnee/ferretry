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
    expect(read).toEqual({ ...first, asleep: [] });
    expect((await subject.read())?.things).toEqual({});
  });

  it('keeps the last look, the times without one and the turn of a lead that was told, in a shape an older build reads as things that are over', async () => {
    const fs = state.createMemoryHostFs();
    const subject = store(fs);
    const at = (hour: number): string =>
      new Date(Date.parse('2026-07-31T00:00:00.000Z') + hour * 3_600_000).toISOString();
    const memory = {
      firstLook: at(0),
      things: {
        'task:F1': { since: at(1) },
        'task:F2': { since: at(1), lead: at(3), told: 'lead', turned: at(4) },
      },
      lastLook: at(9),
      asleep: [{ from: at(2), to: at(8) }],
    };
    await subject.write(memory);
    expect(await subject.read()).toEqual(memory);
    // The file still has the one shape it had: a first look and things by key.
    const port = state.createStatePort({
      home: '/test-warden-stuck',
      pluginId: 'warden',
      files: [WARDEN_STUCK_WORK],
      fs,
    });
    const raw = await port.read(WARDEN_STUCK_WORK);
    expect(raw.ok && Object.keys(raw.value ?? {}).sort()).toEqual(['firstLook', 'format', 'things']);
  });

  it('refuses a write the file schema does not accept', async () => {
    await expect(store().write({ firstLook: 'not a time', things: {} })).rejects.toThrow();
  });
});

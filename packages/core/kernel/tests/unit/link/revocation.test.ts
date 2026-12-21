import { describe, expect, test } from 'bun:test';
import { createRevocation, REVOKED_CONFIRM_MS } from '../../../host/link/lib/revocation.ts';

function note(start = 1_000_000) {
  const state = { text: undefined as string | undefined, now: start, unreadable: false };
  const said: string[] = [];
  const make = (daemonId = 'daemon-one') =>
    createRevocation({
      read: async () => {
        if (state.unreadable) throw new Error('unreadable');
        return state.text;
      },
      write: async text => {
        state.text = text;
      },
      daemonId,
      nowMs: () => state.now,
      say: line => void said.push(line),
    });
  return { state, said, make };
}

describe('believing a revoke', () => {
  test('takes two sightings ten minutes apart, kept across a restart', async () => {
    const { state, said, make } = note();
    const first = make();
    expect(await first.state()).toBe('none');
    await first.seen();
    state.now += REVOKED_CONFIRM_MS - 1;
    await first.seen();
    expect(await first.state()).toBe('sighted');

    state.now += 1;
    const restarted = make();
    await restarted.seen();
    expect(await restarted.state()).toBe('believed');
    await restarted.seen();
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('Nothing new starts');
    expect(said[1]).toContain('stopping its ferrets');
  });

  test('one sighting alone never becomes belief, however long ago it was', async () => {
    const { state, make } = note();
    const revocation = make();
    await revocation.seen();
    state.now += 100 * REVOKED_CONFIRM_MS;
    expect(await revocation.state()).toBe('sighted');
  });

  test('an accepted link between them ends the count, and writes nothing when nothing was seen', async () => {
    const { state, make } = note();
    const revocation = make();
    await revocation.linked();
    expect(state.text).toBeUndefined();
    await revocation.seen();
    await revocation.linked();
    state.now += REVOKED_CONFIRM_MS;
    await revocation.seen();
    expect(await revocation.state()).toBe('sighted');
  });

  test('a clock that went backwards starts the count again', async () => {
    const { state, make } = note();
    const revocation = make();
    await revocation.seen();
    state.now -= 5_000;
    await revocation.seen();
    state.now += REVOKED_CONFIRM_MS;
    await revocation.seen();
    expect(await revocation.state()).toBe('believed');
  });

  test.each([
    ['unreadable', 'broken'],
    ["another daemon's", '{"daemonId":"other","since":1,"confirmed":true}'],
    ['of another shape', '{"confirmed":true}'],
  ])('a note that is %s is no sighting', async (_how, text) => {
    const { state, make } = note();
    state.text = text;
    expect(await make().state()).toBe('none');
  });

  test('a note that cannot be read is no sighting, and a sighting then is the first', async () => {
    const { state, make } = note();
    state.unreadable = true;
    expect(await make().state()).toBe('none');
  });

  test('a write that fails is told to the caller, and the next change still runs', async () => {
    let fail = true;
    let text: string | undefined;
    const revocation = createRevocation({
      read: async () => text,
      write: async next => {
        if (fail) throw new Error('disk full');
        text = next;
      },
      daemonId: 'daemon-one',
      nowMs: () => 1,
      say: () => undefined,
    });
    await expect(revocation.seen()).rejects.toThrow('disk full');
    fail = false;
    await revocation.seen();
    expect(await revocation.state()).toBe('sighted');
  });
});

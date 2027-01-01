import { describe, expect, test } from 'bun:test';
import type { GateTokens } from '../../../../daemon/lib/api/authentication.ts';
import { HostKeys, KEYS_READ_LIMIT_MS } from '../../../../daemon/lib/tokens/host-keys.ts';

const TOKENS: GateTokens = { admin: 'admin-key', warden: 'warden-key' };

/** A store whose loads are ended by hand, one after the other, and a clock moved by hand. */
function world() {
  const loads: PromiseWithResolvers<GateTokens>[] = [];
  let now = 1_000;
  const keys = new HostKeys(
    {
      at: () => 'state/gate/admin-token',
      load: () => {
        const next = Promise.withResolvers<GateTokens>();
        loads.push(next);
        return next.promise;
      },
    },
    () => now,
  );
  return { keys, loads, pass: (ms: number) => (now += ms) };
}

describe('where the reading of the host keys stands', () => {
  test('reading, then known; everybody who waits shares one load', async () => {
    const { keys, loads } = world();
    const waits = [keys.load(), keys.load()];
    expect(keys.tokens()).toBeUndefined();
    expect(keys.unread()).toEqual({ kind: 'reading' });

    loads[0]?.resolve(TOKENS);
    await Promise.all(waits);

    expect(loads).toHaveLength(1);
    expect(keys.tokens()).toEqual(TOKENS);
    expect(keys.unread()).toBeUndefined();
  });

  test('a failed read names its file and stays said while it is tried again; a later good one ends it', async () => {
    const { keys, loads } = world();
    const first = keys.load();
    loads[0]?.reject(new Error('no'));
    await expect(first).rejects.toThrow('no');
    const said = keys.unread();
    expect(said).toEqual({
      kind: 'unreadable',
      sentence:
        'The daemon can let nobody in: it could not read or write its own key file state/gate/admin-token. Its log says why. The owner of this computer puts the file right, then restarts the daemon.',
    });
    expect(keys.tokens()).toBeUndefined();

    const second = keys.load();
    expect(keys.unread()).toEqual(said);
    loads[1]?.resolve(TOKENS);
    await second;

    expect(keys.unread()).toBeUndefined();
    expect(keys.tokens()).toEqual(TOKENS);
  });

  test('a read that never ends is not "reading" for ever: after the limit its file is named, and a late end still counts', async () => {
    const { keys, loads, pass } = world();
    const load = keys.load();
    pass(KEYS_READ_LIMIT_MS - 1);
    expect(keys.unread()).toEqual({ kind: 'reading' });
    pass(1);
    // Nothing failed, so it does not send anybody to the log.
    expect(keys.unread()).toEqual({
      kind: 'unreadable',
      sentence:
        'The daemon can let nobody in: its own key file state/gate/admin-token has not been read for more than a minute. The owner of this computer puts the file right, then restarts the daemon.',
    });
    expect(keys.tokens()).toBeUndefined();

    loads[0]?.resolve(TOKENS);
    await load;
    expect(keys.unread()).toBeUndefined();
  });
});

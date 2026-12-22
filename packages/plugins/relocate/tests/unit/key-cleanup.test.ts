import { expect, test } from 'bun:test';
import { crypto } from '../support/identity.ts';
import { targetWorld } from '../support/target.ts';
import { hostile } from '../support/hostile.ts';
import { FIRST_COMMIT, makeMemoryRepository, runOnMemoryGit } from '../support/memory-git.ts';

runOnMemoryGit();

for (const cancelled of [false, true])
  test(`a ${cancelled ? 'cancelled' : 'losing concurrent'} begin wipes its derived key and HKDF shared secret`, async () => {
    const secrets: Uint8Array[] = [];
    const keys: Uint8Array[] = [];
    const waiting: (() => void)[] = [];
    const tracked = new Proxy(crypto, {
      get(target, property) {
        if (property === 'deriveSharedSecret')
          return async (...args: Parameters<typeof crypto.deriveSharedSecret>) => {
            const shared = await target.deriveSharedSecret(...args);
            if (shared !== null) secrets.push(shared);
            return shared;
          };
        if (property === 'deriveKey')
          return async (...args: Parameters<typeof crypto.deriveKey>) => {
            const key = await target.deriveKey(...args);
            keys.push(key);
            await new Promise<void>(done => waiting.push(done));
            return key;
          };
        const value = Reflect.get(target, property);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const fixture = makeMemoryRepository();
    const b = await targetWorld({ crypto: tracked }, fixture.remote);
    const made = await hostile(b, { head: FIRST_COMMIT, upload: false });
    const request = { header: made.header, sourceDaemonId: made.sourceDaemonId };
    const first = b.importer.begin(made.offerId, request);
    const second = cancelled ? undefined : b.importer.begin(made.offerId, request);
    while (waiting.length < (cancelled ? 1 : 2)) await new Promise(done => setImmediate(done));
    if (cancelled) b.importer.cancel(made.offerId);
    for (const done of waiting) done();
    if (cancelled) await expect(first).rejects.toThrow('already used');
    else {
      await Promise.all([first, second]);
      expect(keys.filter(key => key.every(byte => byte === 0))).toHaveLength(1);
      b.importer.cancel(made.offerId);
    }
    expect(secrets.length).toBe(cancelled ? 1 : 2);
    expect(secrets.every(shared => shared.every(byte => byte === 0))).toBe(true);
    expect(keys.every(key => key.every(byte => byte === 0))).toBe(true);
  });

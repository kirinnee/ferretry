import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';
import { DEEPSEEK_LOGIN_AS_STAGED } from '@ferretry/plugin-logins/contract/testing';

setDefaultTimeout(240_000);

/**
 * "Used by" on a REAL `fyd` over an empty `FY_HOME` (own folder, loopback, a port from 7480-7499, relay off): a login nothing
 * names has no users, even when Runtimes derives a runtime of its own for it. The count is the runtimes whose files name it.
 */
let daemon: FreshDaemon;

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
});

afterAll(async () => {
  await daemon?.stop();
});

const usersOf = async (id: string): Promise<readonly string[] | undefined> => {
  const listed = await daemon.call('GET', '/v1/logins');
  expect(listed.status, listed.text).toBe(200);
  return (listed.json.logins as { id: string; usedBy: readonly string[] }[]).find(login => login.id === id)?.usedBy;
};

describe('a new environment-key login is used by no runtime until a runtime names it', () => {
  it('adds the login, then lists it with no users', async () => {
    // The key exists (a throwaway value), so the login is ready and Runtimes derives a runtime for it.
    const kept = await daemon.call('POST', '/v1/secrets', { name: 'DEEPSEEK_API_KEY', value: 'not-a-real-key-0000' });
    expect(kept.status, kept.text).toBe(200);
    const staged = await daemon.call('POST', '/v1/logins/changes', {
      kind: 'login.add',
      id: 'ds',
      ...DEEPSEEK_LOGIN_AS_STAGED,
    });
    expect(staged.status, staged.text).toBe(200);
    const applied = await daemon.call('POST', `/v1/logins/changes/${staged.json.id as string}/apply`, {});
    expect(applied.status, applied.text).toBe(200);
    expect(await usersOf('ds')).toEqual([]);
    // The one the machine holds from its own Claude setup is as unused.
    const all = await daemon.call('GET', '/v1/logins');
    for (const login of all.json.logins as { id: string; usedBy: readonly string[] }[])
      expect(login.usedBy).toEqual([]);
  });
});

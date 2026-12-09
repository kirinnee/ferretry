/** The port to a login file: it reads `logins/<id>.yaml`, and a choice is ONE `PUT /v1/config/file` that changes only the pool line. */
import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { loginFileLoosens } from '@ferretry/plugin-logins/contract';
import { poolFilesOf } from '../../../app/features/sign-in/pool-files.ts';

interface Call {
  readonly route: string;
  readonly options: { readonly body?: unknown; readonly query?: unknown } | undefined;
}

const fakeClient = (
  file: { exists: boolean; text: string; etag?: string },
  outcome: 'applied' | 'pending' = 'applied',
) => {
  const calls: Call[] = [];
  const client = {
    call: async (route: string, options?: Call['options']) => {
      calls.push({ route, options });
      if (route === 'GET /v1/config/file')
        return { path: 'logins/work.yaml', exists: file.exists, text: file.text, etag: file.etag ?? 'e1' };
      return { path: 'logins/work.yaml', etag: 'e2', outcome };
    },
  } as unknown as PluginClient;
  return { client, calls };
};

describe('poolFilesOf', () => {
  it('reads the pool the file names, and undefined when it names none', async () => {
    const named = fakeClient({ exists: true, text: 'harness: codex\npool: work\n' });
    expect(await poolFilesOf(named.client).read('work')).toBe('work');
    expect(named.calls[0]?.options?.query).toEqual({ path: 'logins/work.yaml' });
    expect(
      await poolFilesOf(fakeClient({ exists: true, text: 'harness: codex\n' }).client).read('work'),
    ).toBeUndefined();
  });

  it('says null for a login with no file of its own: nothing to write to', async () => {
    expect(await poolFilesOf(fakeClient({ exists: false, text: '' }).client).read('work')).toBeNull();
  });

  it('writes the pool with one PUT of the freshly read text and its etag, nothing else changed', async () => {
    const { client, calls } = fakeClient({ exists: true, text: '# mine\nharness: codex\n', etag: 'e1' });
    expect(await poolFilesOf(client).set('work', 'personal')).toBe('applied');
    const puts = calls.filter(call => call.route === 'PUT /v1/config/file');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.options?.body).toEqual({
      path: 'logins/work.yaml',
      text: '# mine\nharness: codex\npool: personal\n',
      etag: 'e1',
    });
  });

  it('says held when the owner has to confirm the edit', async () => {
    const { client } = fakeClient({ exists: true, text: 'harness: codex\n' }, 'pending');
    expect(await poolFilesOf(client).set('work', 'work')).toBe('held');
  });

  it('refuses to write a login that has no file', async () => {
    const { client, calls } = fakeClient({ exists: false, text: '' });
    await expect(poolFilesOf(client).set('work', 'work')).rejects.toThrow();
    expect(calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
  });
});

describe('a file that moved while it was being marked', () => {
  const movedOnce = (times: number) => {
    let puts = 0;
    const calls: string[] = [];
    const client = {
      call: async (route: string) => {
        calls.push(route);
        if (route === 'GET /v1/config/file')
          return { path: 'logins/work.yaml', exists: true, text: 'harness: codex\n', etag: `e${String(calls.length)}` };
        puts += 1;
        if (puts <= times) throw Object.assign(new Error('changed since it was read'), { code: 'config_conflict' });
        return { path: 'logins/work.yaml', etag: 'e9', outcome: 'applied' };
      },
    } as unknown as PluginClient;
    return { client, calls };
  };

  it('is read again and written once more', async () => {
    const { client, calls } = movedOnce(1);
    expect(await poolFilesOf(client).set('work', 'work')).toBe('applied');
    expect(calls).toEqual(['GET /v1/config/file', 'PUT /v1/config/file', 'GET /v1/config/file', 'PUT /v1/config/file']);
  });

  it('says so out loud after a second miss, and tries no third time', async () => {
    const { client, calls } = movedOnce(2);
    await expect(poolFilesOf(client).set('work', 'work')).rejects.toThrow('changed while it was being marked');
    expect(calls.filter(route => route.startsWith('PUT'))).toHaveLength(2);
  });
});

describe('a pool is not authority', () => {
  it('no pool change loosens a login file, so it is never held for the owner', () => {
    const before = { harness: 'codex' as const, store: 'ferretry' as const };
    expect(loginFileLoosens(before, { ...before, pool: 'work' })).toEqual([]);
    expect(loginFileLoosens({ ...before, pool: 'personal' }, { ...before, pool: 'work' })).toEqual([]);
  });
});

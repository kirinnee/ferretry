import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bootHost, realAdapters } from '@ferretry/kernel/host';
import { AdminTokenFile } from '../../../contract/index.ts';
import gateDaemon from '../../../daemon/index.ts';
import { call } from '../../support/build-world.ts';

/**
 * THE MACHINE'S OWN KEY IS GOOD FROM THE FIRST ANSWER. The real host over the real Gate, started a second time on a home that
 * has its keys, with a disk that gives the admin key late: the daemon must not listen while it would refuse that key.
 */
const LATE_MS = 400;

test('a daemon whose keys are read slowly listens only when it knows them: its own key is never refused', async () => {
  const home = await mkdtemp(`${tmpdir()}/fy-keys-before-listen-`);
  let held = 0;
  /** One boot over `home`; answers the status the key got in the moment the daemon began to listen. */
  const start = async (key: string | undefined, slow: boolean): Promise<number | undefined> => {
    const adapters = realAdapters(home, () => {}, { binary: 'fy' });
    const asked = Promise.withResolvers<void>();
    const state: typeof adapters.state = (...of) => {
      const handle = adapters.state(...of);
      const read: typeof handle.port.read = async (file, ...rest) => {
        if (slow && file.path === AdminTokenFile.path) {
          held += 1;
          // Late, or as soon as somebody was answered without it: the old order shows itself at once, whatever the load.
          await Promise.race([asked.promise, Bun.sleep(LATE_MS)]);
        }
        return await handle.port.read(file, ...rest);
      };
      // The handle changes its port when it opens, so it is read each time.
      return {
        ...handle,
        get port() {
          return { ...handle.port, read };
        },
      };
    };
    let status: number | undefined;
    const boot = await bootHost({
      home,
      version: '5.0.0',
      implementations: [gateDaemon],
      adapters: { ...adapters, state },
      listen: async host => {
        if (key !== undefined) status = (await host.dispatch(call('GET', '/v1/plugins', { bearer: key }))).status;
        asked.resolve();
        return { addresses: [], stop: async () => {} };
      },
    });
    if (boot.kind !== 'running') throw new Error(boot.sentence);
    await boot.host.stop();
    return status;
  };
  try {
    await start(undefined, false);
    const key = (await readFile(`${home}/state/gate/admin-token`, 'utf8')).trim();
    expect(key).not.toBe('');

    const status = await start(key, true);

    expect(held).toBe(1);
    expect(status).toBe(200);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a key file that can not be read is named to a caller on this machine, and its right key stays refused', async () => {
  const home = await mkdtemp(`${tmpdir()}/fy-keys-unreadable-`);
  let answer: { readonly status: number; readonly body: unknown } | undefined;
  const start = async (key?: string): Promise<void> => {
    const boot = await bootHost({
      home,
      version: '5.0.0',
      implementations: [gateDaemon],
      adapters: realAdapters(home, () => {}, { binary: 'fy' }),
      listen: async host => {
        if (key !== undefined) {
          const response = await host.dispatch(call('GET', '/v1/plugins', { bearer: key }));
          answer = { status: response.status, body: JSON.parse(String('body' in response ? response.body : '')) };
        }
        return { addresses: [], stop: async () => {} };
      },
    });
    if (boot.kind !== 'running') throw new Error(boot.sentence);
    await boot.host.stop();
  };
  try {
    await start();
    const file = `${home}/state/gate/admin-token`;
    const key = (await readFile(file, 'utf8')).trim();
    await rm(file);
    await mkdir(file);

    await start(key);

    expect(answer).toMatchObject({
      status: 503,
      body: { code: 'admission_unavailable', error: expect.stringContaining('state/gate/admin-token') },
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

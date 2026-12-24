import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * THE FIRST FILE OVER A RUNTIME FERRETRY MAKES ITSELF, on a REAL `fyd`: a login has a runtime without any file, and somebody who can
 * only write files (a ferret can) writes that runtime's first file with another login in it, or lists the login in `withoutRuntime`.
 * Nothing of it is in effect until the owner says yes: while the daemon runs, and after a start that finds the file. The logins and
 * their environment are made up.
 */
let daemon: FreshDaemon;
const at = (name: string) => path.join(daemon.home, 'config', name);
const loginOf = async (name: string): Promise<string | undefined> => {
  const listed = await daemon.call('GET', '/v1/runtimes');
  expect(listed.status, listed.text).toBe(200);
  return (listed.json.runtimes as { name: string; credential: { id: string } }[]).find(row => row.name === name)
    ?.credential.id;
};
const waiting = async (): Promise<string[]> =>
  (((await daemon.call('GET', '/v1/config/status')).json?.pending ?? []) as { path: string }[]).map(item => item.path);
/** Asks until the answer is the expected one or 30 seconds have passed; the last answer is what the test then compares. */
async function until<T>(ask: () => Promise<T>, good: (value: T) => boolean): Promise<T> {
  const end = Date.now() + 30_000;
  for (;;) {
    const value = await ask();
    if (good(value) || Date.now() > end) return value;
    await Bun.sleep(300);
  }
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await mkdir(at('runtimes'), { recursive: true });
  for (const id of ['amber', 'birch']) {
    const text = `${JSON.stringify({ harness: 'claude-code', store: 'environment', env: { FIXTURE: 'made-up' } })}\n`;
    const put = await daemon.call('PUT', '/v1/config/file', { path: `logins/${id}.yaml`, text });
    expect(put.status, put.text).toBe(200);
  }
  expect(
    await until(
      () => loginOf('amber'),
      login => login === 'amber',
    ),
  ).toBe('amber');
});
afterAll(async () => {
  await daemon?.stop();
});

it('a first file on another login waits, and removing it again leaves everything as it was', async () => {
  await writeFile(at('runtimes/amber.yaml'), 'login: birch\nprofile: ferretry-claude\n');
  expect(await until(waiting, paths => paths.length > 0)).toEqual(['runtimes/amber.yaml']);
  expect(await loginOf('amber')).toBe('amber');

  await rm(at('runtimes/amber.yaml'));
  expect(await until(waiting, paths => paths.length === 0)).toEqual([]);
  expect(await loginOf('amber')).toBe('amber');
});

it('a login listed in `withoutRuntime` keeps its runtime until the owner says yes', async () => {
  await writeFile(at('runtimes.yaml'), 'withoutRuntime:\n  - amber\n');
  expect(await until(waiting, paths => paths.length > 0)).toEqual(['runtimes.yaml']);
  expect(await loginOf('amber')).toBe('amber');
  await rm(at('runtimes.yaml'));
  expect(await until(waiting, paths => paths.length === 0)).toEqual([]);
});

it('a file copied in while the daemon was down waits after the start too; with the owner’s yes it is in effect', async () => {
  await daemon.restart(async () => {
    await writeFile(at('runtimes/amber.yaml'), 'login: birch\nprofile: ferretry-claude\n');
  });
  expect(await until(waiting, paths => paths.length > 0)).toEqual(['runtimes/amber.yaml']);
  expect(
    await until(
      () => loginOf('amber'),
      login => login !== undefined,
    ),
  ).toBe('amber');

  // It is a Request, so it stands under "Needs you"; what the card draws names both logins.
  const asked = await until(
    async () => (await daemon.call('GET', '/v1/requests')).text,
    text => text.includes('amber.yaml'),
  );
  expect(asked).toContain('Allow a change to amber.yaml?');
  const card = (await daemon.call('GET', '/v1/config/status')).json.pending as unknown;
  expect(JSON.parse(JSON.stringify(card).replaceAll('\\"', "'"))).toMatchObject([
    {
      path: 'runtimes/amber.yaml',
      changes: [
        "runtime 'amber' would run on login 'birch' instead of 'amber'",
        "limits set on 'amber' would no longer stop it",
        "new ferrets on it use login 'amber' until you say yes",
      ],
    },
  ]);

  const pending = (await daemon.call('GET', '/v1/config/status')).json.pending as { path: string; etag: string }[];
  const etag = pending[0]?.etag;
  expect((await daemon.call('POST', '/v1/config/confirm', { path: 'runtimes/amber.yaml', etag })).status).toBe(200);
  expect(
    await until(
      () => loginOf('amber'),
      login => login === 'birch',
    ),
  ).toBe('birch');
});

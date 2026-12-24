// THROWAWAY, never merged: can somebody who can only write files (a ferret) take a runtime Ferretry made itself off its login?
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(240_000);
const CLI = path.resolve(import.meta.dir, '../../../../../cli/bin/fy.ts');
let daemon: FreshDaemon;
let derived = '';
const say = (what: string, value: unknown) => console.log(`ROW ${what}: ${JSON.stringify(value)}`);
const file = (name: string) => path.join(daemon.home, 'config', name);
const rows = async () => (await daemon.call('GET', '/v1/runtimes')).json.runtimes as { name: string; credential: { id: string } }[];
const loginOf = async (name: string) => (await rows()).find(row => row.name === name)?.credential.id ?? 'GONE';
const settle = async (name: string, from: string) => {
  const until = Date.now() + 25_000;
  while (Date.now() < until && (await loginOf(name)) === from) await Bun.sleep(500);
  return await loginOf(name);
};
async function owner(name: string, text: string): Promise<void> {
  const put = await daemon.call('PUT', '/v1/config/file', { path: name, text });
  expect(put.status, put.text).toBe(200);
  const etag = put.json?.pending?.etag ?? (put.json?.outcome === 'held' ? put.json.etag : undefined);
  if (etag !== undefined) expect((await daemon.call('POST', '/v1/config/confirm', { path: name, etag })).status).toBe(200);
}
beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  const child = Bun.spawn([process.execPath, CLI, 'runtime', 'link', 'claude', '--yes', '--name', 'claude-default'], {
    env: { HOME: daemon.userHome, FY_HOME: daemon.home, FY_URL: daemon.url, PATH: `${path.join(daemon.root, 'bin')}:/usr/bin:/bin`, LANG: 'C.UTF-8', FY_MODEL_CATALOG: 'off', FY_LOCAL_MODELS: 'off', FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_UPDATE_CHECK: 'off' },
    stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
  expect(await child.exited).toBe(0);
  derived = await loginOf('claude-default');
  await owner('logins/other-login.yaml', `${JSON.stringify({ store: 'environment', env: { REVIEW_FIXTURE: 'synthetic' }, harness: 'claude-code' })}\n`);
  await owner('runtimes/claude-default.yaml', 'login: other-login\nprofile: claude-starter\n');
  await settle(derived, 'GONE');
});
afterAll(async () => { await daemon?.stop(); });

it('says what is in effect after each hand edit', async () => {
  say('derived runtime and its login before', [derived, await loginOf(derived)]);
  // CONTROL: a runtime with a file of its own.
  await writeFile(file('runtimes/claude-default.yaml'), `login: ${derived}\nprofile: claude-starter\n`);
  say('CONTROL own file moved by hand, login in effect (other-login = held)', await settle('claude-default', 'other-login'));
  // 1: the derived one, through a new file with another login.
  await writeFile(file(`runtimes/${derived}.yaml`), 'login: other-login\nprofile: claude-starter\n');
  say('1 new file on the derived name, login in effect (its own login = held)', await settle(derived, derived));
  await rm(file(`runtimes/${derived}.yaml`));
  say('1b after the new file is removed again', await settle(derived, 'other-login'));
  // 2: withoutRuntime.
  const before = await readFile(file('runtimes.yaml'), 'utf8').catch(() => '');
  await writeFile(file('runtimes.yaml'), `${before.trimEnd()}\nwithoutRuntime:\n  - ${derived}\n`.trimStart());
  say('2 withoutRuntime by hand (GONE = in effect without a yes)', await settle(derived, await loginOf(derived)));
  const held = await daemon.call('GET', '/v1/config');
  say('held files', JSON.stringify(held.json).match(/"path":"[^"]+"[^{}]*"state":"held"/gu) ?? held.status);
});

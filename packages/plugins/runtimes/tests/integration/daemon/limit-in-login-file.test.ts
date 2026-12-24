import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(240_000);

/**
 * A spend limit that is accepted must be one that works. A REAL `fyd` on a bare machine (the repository's fake `claude`), invented login ids
 * and amounts. Before this rule a limit written into a login's own file was accepted, the check said nothing, and nothing measured it
 * (only config/usage.yaml is measured). Now every door that writes refuses a new or changed one with the lines for usage.yaml, a file that
 * already has one loads and warns, and the two places that DO write limits (the Budgets route and `fy login budget`) write usage.yaml.
 */
let daemon: FreshDaemon;

const LOGIN = 'store: environment\nenv:\n  SYNTHETIC: fixture\nharness: claude-code\n';
const LIMITS = 'budget:\n  daily:\n    trigger: 5.25\n    hard: 10.5\n';
const SENTENCE =
  'Limits live in one place: config/usage.yaml. Write them there:\nbudgets:\n  walk-2:\n    daily: { trigger: 5.25, hard: 10.50 }';

async function put(file: string, text: string) {
  return await daemon.call('PUT', '/v1/config/file', { path: file, text });
}
async function writeConfig(file: string, text: string): Promise<void> {
  const done = await put(file, text);
  expect(done.status, done.text).toBe(200);
  const etag = done.json?.pending?.etag ?? (done.json?.outcome === 'held' ? done.json.etag : undefined);
  if (etag !== undefined) {
    const confirmed = await daemon.call('POST', '/v1/config/confirm', { path: file, etag });
    expect(confirmed.status, confirmed.text).toBe(200);
  }
}
const measured = async (): Promise<string[]> =>
  ((await daemon.call('GET', '/v1/usage/budgets')).json.budgets as { login: { id?: string } | string }[]).map(row =>
    typeof row.login === 'string' ? row.login : String(row.login?.id),
  );
const onDisk = async (file: string): Promise<string> => await readFile(path.join(daemon.home, 'config', file), 'utf8');
async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 60_000;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await Bun.sleep(300);
    value = await read();
  }
  return value;
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
});
afterAll(async () => {
  await daemon?.stop();
});

it('a limit in a login file is refused at the file door with the exact lines, and nothing is written', async () => {
  const refused = await put('logins/walk-2.yaml', LOGIN + LIMITS);
  expect(refused.status, refused.text).toBe(422);
  expect(refused.json.issues).toHaveLength(1);
  expect(refused.json.issues[0].message).toBe(SENTENCE);
  expect(refused.json.issues[0].path).toBe('logins/walk-2.yaml');
  await expect(onDisk('logins/walk-2.yaml')).rejects.toThrow();
  expect(await measured()).toEqual([]);
});

it('the same login without a limit is accepted; the limit in usage.yaml is measured; a save that keeps or drops a file-limit is accepted', async () => {
  await writeConfig('logins/walk-2.yaml', LOGIN);
  await writeConfig('usage.yaml', 'budgets:\n  walk-2:\n    daily:\n      trigger: 5.25\n      hard: 10.5\n');
  expect(await measured()).toEqual(['walk-2']);

  // A hand edit cannot be refused: the file loads, everything else in it is in effect, and the check carries the warning and its own fix.
  await writeFile(path.join(daemon.home, 'config/logins/walk-2.yaml'), LOGIN + LIMITS);
  const status = await eventually(
    async () => (await daemon.call('GET', '/v1/config/status')).json,
    seen => JSON.stringify(seen.issues ?? []).includes('not in effect'),
  );
  const note = (status.issues as { path: string; severity: string; message: string; fix: string }[]).find(issue =>
    issue.message.includes('not in effect'),
  );
  expect(note).toMatchObject({
    path: 'logins/walk-2.yaml',
    severity: 'warning',
    message: `This limit is not in effect. ${SENTENCE.replace('Limits live in one place: config/usage.yaml. Write them there:', 'Limits live in config/usage.yaml:')}`,
    fix: 'Write the limit in config/usage.yaml (if it already has `budgets:`, add the login under the `budgets` you already have), then take `budget` out of this file.',
  });
  expect(status.files).toContainEqual(expect.objectContaining({ path: 'logins/walk-2.yaml', state: 'ok' }));

  // Saving the file as it is (untouched) is accepted, and so is taking the limit out: neither waits for the owner's yes.
  const same = await put('logins/walk-2.yaml', LOGIN + LIMITS);
  expect(same.status, same.text).toBe(200);
  expect(same.json.outcome).not.toBe('pending');
  const out = await put('logins/walk-2.yaml', LOGIN);
  expect(out.status, out.text).toBe(200);
  expect(out.json.outcome, out.text).not.toBe('pending');
  expect(await onDisk('logins/walk-2.yaml')).toBe(LOGIN);
});

it('the Budgets form route and `fy login budget` write config/usage.yaml, nothing in the login file', async () => {
  const view = (await daemon.call('GET', '/v1/usage/budgets')).json as { etag: string };
  const saved = await daemon.call('PATCH', '/v1/usage/budget', {
    login: 'walk-2',
    etag: view.etag,
    budget: { daily: { trigger: 6, hard: 12.5 }, weekly: { hard: 80 } },
  });
  expect(saved.status, saved.text).toBeLessThan(300);
  const yaml = await eventually(
    async () => await onDisk('usage.yaml'),
    text => text.includes('12.5'),
  );
  expect(yaml).toContain('12.5');
  expect(yaml).toContain('80');
  expect(await onDisk('logins/walk-2.yaml')).toBe(LOGIN);

  const cli = Bun.spawn(
    [
      process.execPath,
      path.resolve(import.meta.dir, '../../../../../cli/bin/fy.ts'),
      'login',
      'budget',
      'walk-2',
      '--daily-hard',
      '9',
    ],
    {
      env: {
        HOME: daemon.userHome,
        FY_HOME: daemon.home,
        FY_URL: daemon.url,
        PATH: `${path.join(daemon.root, 'bin')}:/usr/bin:/bin`,
        LANG: 'C.UTF-8',
        FY_MODEL_CATALOG: 'off',
        FY_LOCAL_MODELS: 'off',
        FY_RELAY_DIRECTORY_ORIGIN: 'off',
        FY_UPDATE_CHECK: 'off',
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const out = `${await new Response(cli.stdout).text()}${await new Response(cli.stderr).text()}`;
  expect(await cli.exited, out).toBe(0);
  const after = await eventually(
    async () => await onDisk('usage.yaml'),
    text => /hard: 9\b/u.test(text),
  );
  expect(after).toMatch(/hard: 9\b/u);
  expect(await onDisk('logins/walk-2.yaml')).toBe(LOGIN);
});

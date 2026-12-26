/**
 * THROWAWAY (never merged): a login of the computer's own (store: host) whose status line wrote 64 percent used shows "36% left"
 * on the first page and in Insights, over a REAL daemon and a real browser. The sign-in file and the number are invented.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { signInDigestOf } from '../../../plugins/logins/daemon/adapters/credentials/host-claude-file.ts';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
let world: World;
let page: Page;
let folderPath = '';
const NOW = Date.now();
const savedHome = process.env.HOME;

const findDirs = async (root: string, name: string, depth = 6): Promise<string[]> => {
  if (depth < 0) return [];
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    if (entry.name === name) out.push(path);
    out.push(...(await findDirs(path, name, depth - 1)));
  }
  return out;
};

beforeAll(async () => {
  // The daemon's own idea of the computer's home is fixed when the process starts (os.homedir ignores a later process.env.HOME), so the
  // invented home is handed in from outside: HOME=<dir> bun test, FY_USER_HOME=<dir>.
  const user = process.env.FY_USER_HOME ?? (await mkdtemp(join(tmpdir(), 'fy-user-home-')));
  await mkdir(join(user, '.claude'), { recursive: true });
  const signInFile = JSON.stringify({
    claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: NOW + 3_600_000 },
  });
  await writeFile(join(user, '.claude', '.credentials.json'), signInFile, { mode: 0o600 });
  if (process.env.FY_USER_HOME === undefined) process.env.HOME = user;
  world = await startWorld({ seed: 12, board: false });
  // HOME stays the invented one: the daemon reads the computer's home lazily.
  // The 64 percent arrives as a ferret's status line hands it in: the real `fy statusline`, with the login named in its environment.
  const folderPath0 = join(world.daemon.home, 'state', 'logins', 'credentials', 'terminal');
  folderPath = folderPath0;
  const writeNumber = async (percent: number) => {
    const payload = JSON.stringify({
      rate_limits: {
        five_hour: { used_percentage: 10, resets_at: Math.trunc((NOW + 2 * 3_600_000) / 1000) },
        seven_day: { used_percentage: percent, resets_at: Math.trunc((NOW + 3 * 86_400_000) / 1000) },
      },
    });
    const child = Bun.spawn({
      cmd: ['bun', join(process.cwd(), 'packages/cli/bin/fy.ts'), 'statusline'],
      env: { ...process.env, FY_HOME: world.daemon.home, FY_CREDENTIAL: 'terminal', HOME: user },
      stdin: new TextEncoder().encode(payload),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    console.log(`STATUSLINE ${percent} exit ${await child.exited}`);
  };
  const staged = await world.adminCall('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id: 'terminal',
    harness: 'claude-code',
    store: 'host',
  });
  if (staged.status !== 200) throw new Error(`stage ${staged.status} ${staged.text.slice(0, 300)}`);
  const applied = await world.adminCall(
    'POST',
    `/v1/logins/changes/${(JSON.parse(staged.text) as { id: string }).id}/apply`,
    {},
  );
  if (applied.status !== 200) throw new Error(`apply ${applied.status} ${applied.text.slice(0, 300)}`);
  // one look first (the list), then the number as a ferret's status line hands it in: 63, then 64
  await world.adminCall('GET', '/v1/logins');
  await writeNumber(63);
  await world.adminCall('GET', '/v1/logins');
  await writeNumber(64);
  const target = await world.pairTarget();
  ({ page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await page
    .waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 })
    .catch(async () => {
      if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).first().click();
      await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
    });
});
afterAll(async () => {
  await world?.stop();
  process.env.HOME = savedHome;
});
const at = (path: string) => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;

test('the daemon says 64 percent used for the terminal login', async () => {
  let weekly: number | undefined;
  for (let i = 0; i < 12 && weekly === undefined; i += 1) {
    const answer = JSON.parse((await world.adminCall('GET', '/v1/logins')).text) as {
      logins: { id: string; usage: { weekly: { usedPercent?: number }; fiveHour: { usedPercent?: number } } }[];
    };
    const row = answer.logins.find(login => login.id === 'terminal');
    weekly = row?.usage.weekly.usedPercent;
    console.log(`DAEMON USAGE try ${i} ${JSON.stringify(row?.usage)}`);
    if (weekly === undefined) await new Promise(resolve => setTimeout(resolve, 6_000));
  }
  console.log(`FOLDER AFTER ${(await readdir(folderPath)).join(',')}`);
  console.log(`SEEN AFTER ${await readFile(join(folderPath, 'seen-sign-in.json'), 'utf8').catch(() => 'none')}`);
  expect(weekly).toBe(64);
});

for (const [name, path] of [
  ['the first page', ''],
  ['Insights', '/insights'],
] as const)
  test(`${name} says 36% left`, async () => {
    await page.goto(at(path));
    await page.waitForLoadState('load');
    await page.waitForSelector('.fy-together__num', { timeout: 30_000 });
    const text = await page.evaluate(() => document.querySelector('.fy-together')?.textContent ?? '');
    console.log(`${name.toUpperCase()} SAYS ${text.slice(0, 160)}`);
    expect(text).toContain('36%');
  });

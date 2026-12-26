/**
 * THROWAWAY (never merged): a login of the computer's own (store: host) over a REAL daemon and a real browser. Invented sign-in
 * file; the number arrives through the real `fy statusline`. Order: login added, one list, then 63, a list, then 64, a list.
 * FY_TRY_DEAD=1 writes the sign-in file as dead (past expiry, no refresh token) to see whether the daemon reads that file at all.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
let world: World;
let page: Page;
let user = '';
const NOW = Date.now();
const savedHome = process.env.HOME;
const DEAD = process.env.FY_TRY_DEAD === '1';

const list = async (): Promise<{ status: unknown; usage: unknown } | undefined> => {
  const answer = JSON.parse((await world.adminCall('GET', '/v1/logins')).text) as {
    logins: { id: string; status: { word: string; reason?: string }; usage: unknown }[];
  };
  const row = answer.logins.find(login => login.id === 'terminal');
  return row === undefined ? undefined : { status: `${row.status.word}/${row.status.reason ?? ''}`, usage: row.usage };
};
const folder = () => join(world.daemon.home, 'state', 'logins', 'credentials', 'terminal');
const statusline = async (week: number): Promise<void> => {
  const payload = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 10, resets_at: Math.trunc((NOW + 2 * 3_600_000) / 1000) },
      seven_day: { used_percentage: week, resets_at: Math.trunc((NOW + 3 * 86_400_000) / 1000) },
    },
  });
  const child = Bun.spawn({
    cmd: ['bun', join(process.cwd(), 'packages/cli/bin/fy.ts'), 'statusline'],
    env: { ...process.env, FY_HOME: world.daemon.home, FY_CREDENTIAL: 'terminal', HOME: user },
    stdin: new TextEncoder().encode(payload),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  console.log(`STEP statusline ${week} exit ${await child.exited}`);
};
const pause = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 3_000));
const step = async (name: string): Promise<{ status: unknown; usage: unknown } | undefined> => {
  const row = await list();
  const files = (await readdir(folder()).catch(() => ['(no folder)'])).join(',');
  const seen = await readFile(join(folder(), 'seen-sign-in.json'), 'utf8').catch(() => 'none');
  console.log(`STEP ${name}: ${JSON.stringify(row)} files=${files} seen=${seen.slice(0, 160)}`);
  return row;
};

beforeAll(async () => {
  user = process.env.FY_USER_HOME ?? (await mkdtemp(join(tmpdir(), 'fy-user-home-')));
  await mkdir(join(user, '.claude'), { recursive: true });
  const signIn = DEAD
    ? { claudeAiOauth: { accessToken: 'fake-access', expiresAt: NOW - 3_600_000 } }
    : { claudeAiOauth: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: NOW + 3_600_000 } };
  await writeFile(join(user, '.claude', '.credentials.json'), JSON.stringify(signIn), { mode: 0o600 });
  world = await startWorld({ seed: 12, board: false });
  const staged = await world.adminCall('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id: 'terminal',
    harness: 'claude-code',
    store: 'host',
  });
  if (staged.status !== 200) throw new Error(`stage ${staged.status} ${staged.text.slice(0, 300)}`);
  const applied = await world.adminCall('POST', `/v1/logins/changes/${(JSON.parse(staged.text) as { id: string }).id}/apply`, {});
  if (applied.status !== 200) throw new Error(`apply ${applied.status} ${applied.text.slice(0, 300)}`);
});
afterAll(async () => {
  await world?.stop();
});

test('the order: login, one list, 63, list, 64, list', async () => {
  await step('after login (one look)');
  await pause();
  await statusline(63);
  await pause();
  await step('after 63');
  await pause();
  await statusline(64);
  await pause();
  const row = await step('after 64');
  if (DEAD) return;
  expect((row?.usage as { weekly: { usedPercent?: number } }).weekly.usedPercent).toBe(64);
});

for (const [name, path] of [
  ['the first page', ''],
  ['Insights', '/insights'],
] as const)
  test(`${name} says 36% left`, async () => {
    if (DEAD) return;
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
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`);
    await page.waitForLoadState('load');
    // The setup holds the page twice (the "Express or Advanced?" sheet, then the page's own checklist): decline each as a person does.
    for (let round = 0; round < 4; round += 1) {
      const skip = page.getByText('Skip for now').first();
      if (!(await skip.waitFor({ state: 'visible', timeout: 6_000 }).then(() => true, () => false))) break;
      console.log(`SETUP held the page at ${page.url()}; skipping (${round})`);
      await skip.click();
      await page.waitForTimeout(1_500);
    }
    console.log(`SETUP done at ${page.url()}`);
    await page.waitForSelector('.fy-together__num', { timeout: 30_000 }).catch(async () => {
      console.log(`NOCARD ${name} body=${JSON.stringify(((await page.evaluate(() => document.body.innerText)) ?? '').slice(0, 500))}`);
      await page.screenshot({ path: `/home/kirin/runs/nocard-${name.replace(/ /g, '-')}.png` });
    });
    const text = await page.evaluate(() => document.querySelector('.fy-together')?.textContent ?? '');
    console.log(`${name.toUpperCase()} SAYS ${text.slice(0, 160)}`);
    expect(text).toContain('36%');
  });

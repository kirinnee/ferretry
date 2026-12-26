/** STEP 0 (throwaway, never merged): what the real app says for a Ferretry-kept Claude login with no label, and which lists stay old. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);
let world: World;
let context: BrowserContext;
let page: Page;
const say = (line: string): void => void process.stdout.write(`@@ ${line}\n`);
const login = async (id: string, label?: string): Promise<void> => {
  const dir = join(world.daemon.home, 'config', 'logins');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${id}.yaml`),
    `harness: claude-code\nstore: ferretry\n${label === undefined ? '' : `label: ${label}\n`}`,
  );
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const lines = (text: string): string[] =>
  text
    .split('\n')
    .map(l => l.trim())
    .filter(l => /sign.?in|signed|Claude|work|runtime|Needs/i.test(l));

beforeAll(async () => {
  world = await startWorld({ seed: 5, board: false });
  await login('claude-you');
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  try {
    await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
    if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
  } catch (error) {
    say(
      `pairing did not show the toast: ${page.url().replace(/#.*/, '')} :: ${JSON.stringify((await page.innerText('body')).slice(0, 600))}`,
    );
  }
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});
afterAll(async () => {
  await world?.stop();
});

test('step 0', async () => {
  const base = `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
  const api = async (path: string) => (await world.adminCall('GET', path)).text;
  say(`GET /v1/runtimes: ${(await api('/v1/runtimes')).slice(0, 700)}`);
  const screens: [string, string][] = [
    ['home', base],
    ['settings logins', `${base}/settings/logins/logins`],
    ['settings runtimes', `${base}/settings/runtimes`],
    ['ferrets', `${base}/ferrets`],
    ['projects', `${base}/projects`],
    ['warden', `${base}/warden`],
  ];
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [name, url] of screens) {
    await page.goto(url);
    await sleep(4000);
    say(`${name}: ${JSON.stringify(lines(await page.innerText('body')).slice(0, 14))}`);
  }
  // New ferret
  await page.goto(`${base}/ferrets`);
  await sleep(3000);
  const newFerret = page.getByRole('button', { name: /new ferret/i }).first();
  if (await newFerret.count()) {
    await newFerret.click();
    await sleep(3000);
    say(`new ferret: ${JSON.stringify(lines(await page.innerText('body')).slice(0, 14))}`);
  } else say('new ferret: no button found');

  // (b) lists stay old: three pages open, then a second login arrives with a label.
  const pages: [string, Page][] = [];
  for (const [name, url] of [
    ['home', base],
    ['settings logins', `${base}/settings/logins/logins`],
    ['ferrets', `${base}/ferrets`],
  ] as const) {
    const p = await context.newPage();
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.goto(url);
    pages.push([name, p]);
  }
  await sleep(5000);
  const before = await Promise.all(
    pages.map(
      async ([n, p]) =>
        [
          n,
          (await p.innerText('body')).includes('Claude · work') || (await p.innerText('body')).includes('work'),
        ] as const,
    ),
  );
  say(`before the second login: ${JSON.stringify(before)}`);
  await login('claude-work', 'work');
  await sleep(10_000);
  const after = await Promise.all(
    pages.map(async ([n, p]) => [n, /\bwork\b/.test(await p.innerText('body'))] as const),
  );
  say(`10 s after the second login (no reload): shows "work": ${JSON.stringify(after)}`);
  say(`GET /v1/runtimes now: ${(await api('/v1/runtimes')).replace(/\s+/g, ' ').slice(0, 900)}`);
  for (const [n, p] of pages) {
    await p.reload();
    await sleep(4000);
    say(`after reload ${n}: shows work: ${/\bwork\b/.test(await p.innerText('body'))}`);
  }
  expect(true).toBe(true);
});

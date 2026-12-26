import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(1_200_000);
const SHOTS = process.env.WALK_SHOTS ?? '';
const say = (line: string): void => console.log(`WALK|${line}`);
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const HOME = process.env.HOME as string;
const widths = [
  { name: '390-light', width: 390, height: 844, touch: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, touch: true, scheme: 'dark' },
  { name: '1280-light', width: 1280, height: 900, touch: false, scheme: 'light' },
  { name: '1280-dark', width: 1280, height: 900, touch: false, scheme: 'dark' },
] as const;
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
let world: World;

const text = async (page: Page, what: string): Promise<void> => {
  const words = (await page.evaluate(() => document.body.innerText)).split('\n').map(line => line.trim()).filter(Boolean);
  say(`text|${what}|${words.join(' / ').slice(0, 1800)}`);
};
const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS !== '') await page.screenshot({ path: `${SHOTS}/${name}.jpg`, type: "jpeg", quality: 70 });
};
const open = async (size: (typeof widths)[number]): Promise<{ context: BrowserContext; page: Page }> => {
  const browser: Browser = await sharedChromium();
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.touch, hasTouch: size.touch, colorScheme: size.scheme });
  const page = await context.newPage();
  const target = await world.pairTarget();
  await page.goto(target.url);
  await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  return { context, page };
};

describe('a second runtime on the one sign-in of this computer, as a person meets it', () => {
  beforeAll(async () => {
    const agy = join(HOME, 'agy');
    await writeFile(agy, `#!/bin/sh\ncase "$1" in --version) echo 1.5.32; exit 0 ;; esac\nexit 1\n`);
    await chmod(agy, 0o755);
    const cli = join(HOME, '.gemini/antigravity-cli');
    await mkdir(cli, { recursive: true, mode: 0o700 });
    await writeFile(join(cli, 'antigravity-oauth-token-unified'), 'made-up\n', { mode: 0o600 });
    world = await startWorld({ seed: 7, talk: true, board: false });
    const call = world.adminCall as unknown as Call;
    const config = join(world.daemon.home, 'config');
    await writeFile(join(config, 'harness-antigravity.yaml'), `binary: ${agy}\n`, { mode: 0o600 });
    await writeFile(join(config, 'runtimes/antigravity-plain.yaml'), 'harness: antigravity\nlogin: antigravity\nprofile: plain\n', { mode: 0o600 });
    await sleep(3000);
    const status = JSON.parse((await call('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
    for (const held of status.pending ?? []) say(`confirm|${held.path} ${(await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag })).status}`);
    await sleep(2000);
  });
  afterAll(async () => { await world?.stop(); });
  for (const size of widths)
    test(`at ${size.name}`, async () => {
      const { context, page } = await open(size);
      const call = world.adminCall as unknown as Call;
      const at = (path: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;
      const step = async (name: string, run: () => Promise<void>): Promise<void> => {
        await run().catch(async (error: Error) => say(`FAILED|${size.name}|${name}|${error.message.split('\n')[0]}`));
        await shot(page, `${size.name}-${name}`);
        await text(page, `${size.name}|${name}`);
      };
      const here = `/settings/runtimes/runtimes#machines/${encodeURIComponent(world.daemonId)}/runtimes`;
      await step('1-agents', async () => { await page.goto(at('/settings/runtimes/runtimes')); await sleep(6000); });
      await step('2-add', async () => { await page.goto(at(`${here}/add%3Aantigravity`)); await sleep(5000); });
      say(`line|${size.name}|${JSON.stringify(await page.locator('[data-add-runtime-shared-account]').allInnerTexts())}|name=${await page.locator('[data-add-runtime-name]').first().inputValue().catch(() => '')}`);
      await step('3-done', async () => { await page.getByRole('button', { name: 'Add runtime' }).last().click({ timeout: 5000 }); await sleep(5000); });
      await step('4-agents-after', async () => { await page.goto(at('/settings/runtimes/runtimes')); await sleep(6000); });
      await step('6-new', async () => { await page.goto(at('/new')); await sleep(6000); });
      await step('7-logins', async () => { await page.goto(at('/settings/logins')); await sleep(5000); });
      await step('5-open', async () => { await page.locator('[data-runtime-row]').first().click({ timeout: 5000 }); await sleep(4000); });
      await context.close();
    });
});

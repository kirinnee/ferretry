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
  { name: '344-light', width: 344, height: 800, touch: true, scheme: 'light' },
  { name: '344-dark', width: 344, height: 800, touch: true, scheme: 'dark' },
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
    await writeFile(join(config, 'runtimes/antigravity-plain.yaml'), 'harness: antigravity\nlogin: antigravity\nprofile: plain\nlabel: Quartz long name for the studio laptop runtime\n', { mode: 0o600 });
    const opencode = join(HOME, 'opencode');
    await writeFile(opencode, '#!/bin/sh\ncase "$1" in --version) echo 2.1.0; exit 0 ;; esac\nexit 1\n');
    await chmod(opencode, 0o755);
    await writeFile(join(config, 'harness-opencode.yaml'), `binary: ${opencode}\n`, { mode: 0o600 });
    await call('POST', '/v1/secrets', { name: 'ZAI_API_KEY', value: 'made-up-key-not-real' });
    const staged = await call('POST', '/v1/logins/changes', { kind: 'login.add', id: 'glm', harness: 'claude-code', store: 'environment', preset: 'zai-glm', env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' } });
    if (staged.status === 200) await call('POST', `/v1/logins/changes/${(JSON.parse(staged.text) as { id: string }).id}/apply`, {});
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
      const toEnd = async (): Promise<void> => { await page.evaluate(() => { for (const el of Array.from(document.querySelectorAll('*'))) if (el.scrollHeight > el.clientHeight + 20) el.scrollTop = el.scrollHeight; window.scrollTo(0, document.body.scrollHeight); }); await sleep(800); };
      await step('s1-status-top', async () => { await page.goto(at('/status')); await sleep(7000); });
      await step('s2-status-end', async () => { await toEnd(); });
      await step('r1-list', async () => { await page.goto(at('/settings/runtimes/runtimes')); await sleep(6000); });
      await step('r2-list-end', async () => { await toEnd(); });
      await step('r3-add', async () => { await page.goto(at(`${here}/add%3Aantigravity`)); await sleep(5000); });
      await step('n1-new-tile', async () => { await page.goto(at('/new')); await sleep(6000); await page.locator('[data-agent-row]').last().scrollIntoViewIfNeeded({ timeout: 8000 }); await sleep(800); });
      await context.close();
    });
});

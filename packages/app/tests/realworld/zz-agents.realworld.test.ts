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
  { name: '390', width: 390, height: 844, touch: true },
  { name: '1280', width: 1280, height: 900, touch: false },
] as const;
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
let world: World;
let ferret = '';

const text = async (page: Page, what: string): Promise<void> => {
  const words = (await page.evaluate(() => document.body.innerText)).split('\n').map(line => line.trim()).filter(Boolean);
  say(`text|${what}|${words.join(' / ').slice(0, 1500)}`);
};
const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS !== '') await page.screenshot({ path: `${SHOTS}/${name}.jpg`, type: 'jpeg', quality: 75 });
};
const open = async (size: (typeof widths)[number]): Promise<{ context: BrowserContext; page: Page }> => {
  const browser: Browser = await sharedChromium();
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.touch, hasTouch: size.touch });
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

describe('the coding agents as a person meets them', () => {
  beforeAll(async () => {
    const agy = join(HOME, 'agy');
    const agent = join(import.meta.dir, 'bad-network/ferret-tail/fakes/acp-agent-bin.ts');
    await writeFile(agy, `#!/bin/sh\ncase "$1" in --version) echo 1.5.32; exit 0 ;; acp) exec ${process.execPath} ${agent} the build is green ;; esac\nexit 1\n`);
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
    const status = JSON.parse((await call('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[]; problems?: unknown };
    for (const held of status.pending ?? []) say(`confirm|${held.path} ${(await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag })).status}`);
    await sleep(2000);
    const runtimes = JSON.parse((await call('GET', '/v1/runtimes')).text) as { runtimes: { name: string; launch: unknown; discovery?: { default?: string; choices: { id: string }[] } }[] };
    for (const item of runtimes.runtimes) say(`runtime|${item.name}|${JSON.stringify(item.launch)}|default ${item.discovery?.default}|${item.discovery?.choices.map(choice => choice.id).join(' ')}`);
    const started = await call('POST', '/v1/ferrets', { name: 'Ada', runtime: 'antigravity-plain', harness: 'antigravity', folder: join(world.daemon.home, '..', 'work-talk'), mode: 'interactive', prompt: 'Say hello' });
    say(`start|${started.status} ${started.text.slice(0, 400)}`);
    ferret = (JSON.parse(started.text) as { id?: string; ferret?: { id?: string } }).id ?? (JSON.parse(started.text) as { ferret?: { id?: string } }).ferret?.id ?? '';
    await sleep(8000);
    say(`models|${JSON.stringify(await call('GET', `/v1/ferrets/${ferret}/models`)).slice(0, 500)}`);
    say(`ferret|${(await call('GET', `/v1/ferrets/${ferret}`)).text.slice(0, 700)}`);
  });
  afterAll(async () => { await world?.stop(); });
  for (const size of widths)
    test(`at ${size.name}`, async () => {
      const { context, page } = await open(size);
      const at = (path: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;
      const step = async (name: string, run: () => Promise<void>): Promise<void> => {
        await run().catch(async (error: Error) => say(`FAILED|${size.name}|${name}|${error.message.split('\n')[0]}`));
        await shot(page, `${size.name}-${name}`);
        await text(page, `${size.name}|${name}`);
      };
      await step('chat', async () => { await page.goto(at(`/ferrets/${ferret}/chat`)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 }); await sleep(4000); });
      await step('chat-model', async () => {
        const bar = page.getByRole('button', { name: /Flash|Default|model/iu });
        say(`bar|${size.name}|${JSON.stringify(await bar.allInnerTexts())} ${JSON.stringify(await bar.evaluateAll(all => all.map(e => e.getAttribute('aria-label'))))}`);
        await bar.first().click({ timeout: 5000 });
        await sleep(2500);
      });
      await step('restart-open', async () => {
        await page.keyboard.press('Escape'); await page.goto(at(`/ferrets/${ferret}/chat`)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 }); await sleep(3000);
        await page.getByRole('button', { name: /^(Options|Actions)/u }).first().click({ timeout: 5000 }); await sleep(1500);
      });
      await step('restart-press', async () => { await page.getByText('Restart CLI', { exact: false }).last().click({ timeout: 5000 }); await sleep(3000); });
      await step('restart-sure', async () => { await page.getByRole('button', { name: /^Restart/u }).last().click({ timeout: 5000 }); await sleep(6000); });
      say(`after-press|${size.name}|${(await (world.adminCall as unknown as Call)('GET', `/v1/ferrets/${ferret}`)).text.match(/"launchCount":\d+/u)?.[0]}`);
      const route = await (world.adminCall as unknown as Call)('POST', `/v1/ferrets/${ferret}/move`, { agent: 'antigravity-plain' });
      say(`restart-route|${size.name}|${route.status} ${route.text.slice(0, 400)}`);
      if (process.env.WALK_RESTART === '1') return;
      await step('new', async () => { await page.goto(at('/new')); await sleep(6000); });
      await step('new-antigravity', async () => {
        const pick = page.getByText(/Antigravity/u).first();
        await pick.click({ timeout: 5000 });
        await sleep(2000);
      });
      for (const [name, path] of [['logins', '/settings/logins'], ['runtimes', '/settings/runtimes/runtimes'], ['agents', '/settings/runtimes/agents'], ['add', `/settings/runtimes/runtimes#machines/${encodeURIComponent(world.daemonId)}/runtimes/add%3Aantigravity`]] as const)
        await step(name, async () => { await page.goto(at(path)); await sleep(5000); });
      await step('add-press', async () => { await page.getByRole('button', { name: 'Add runtime' }).last().click({ timeout: 5000 }); await sleep(3000); });
      await context.close();
    });
});

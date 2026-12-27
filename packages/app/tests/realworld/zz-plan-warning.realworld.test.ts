import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

/** THROWAWAY: pictures of the plan line (GLM key made up, Copilot a stand-in program). */
setDefaultTimeout(900_000);
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const HOME = process.env.HOME as string;
const SHOTS = process.env.WALK_SHOTS ?? '';
const sizes = [
  { name: '390', width: 390, height: 844, touch: true },
  { name: '1280', width: 1280, height: 900, touch: false },
] as const;
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
let world: World;
const say = (line: string): void => console.log(`WALK|${line}`);

const open = async (size: (typeof sizes)[number]): Promise<{ context: BrowserContext; page: Page }> => {
  const browser = await sharedChromium();
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    isMobile: size.touch,
    hasTouch: size.touch,
    colorScheme: 'light',
  });
  const page = await context.newPage();
  const target = await world.pairTarget();
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  return { context, page };
};

beforeAll(async () => {
  world = await startWorld({ seed: 7, talk: true, board: false });
  const call = world.adminCall as unknown as Call;
  const config = join(world.daemon.home, 'config');
  for (const [name, version] of [
    ['opencode', '2.1.0'],
    ['copilot', '1.0.40'],
  ] as const) {
    const path = join(HOME, name);
    await writeFile(path, `#!/bin/sh\ncase "$1" in --version) echo ${version}; exit 0 ;; esac\nexit 1\n`);
    await chmod(path, 0o755);
    await writeFile(join(config, `harness-${name}.yaml`), `binary: ${path}\n`, { mode: 0o600 });
  }
  await call('POST', '/v1/secrets', { name: 'ZAI_API_KEY', value: 'made-up-key-not-real' });
  const staged = await call('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id: 'glm',
    harness: 'claude-code',
    store: 'environment',
    preset: 'zai-glm',
    env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' },
  });
  if (staged.status === 200)
    await call('POST', `/v1/logins/changes/${(JSON.parse(staged.text) as { id: string }).id}/apply`, {});
  await sleep(3000);
  const status = JSON.parse((await call('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
  for (const held of status.pending ?? []) await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
  await sleep(2000);
});
afterAll(async () => {
  await world?.stop();
});

const at = (path: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;
const add = (key: string): string =>
  `/settings/runtimes/runtimes#machines/${encodeURIComponent(world.daemonId)}/runtimes/${encodeURIComponent(`add:${key}`)}`;
const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS !== '') await page.screenshot({ path: `${SHOTS}/${name}.jpg`, type: 'jpeg', quality: 75 });
};
const lines = async (page: Page): Promise<string[]> =>
  await page.locator('[data-plan-warning]').evaluateAll(all => all.map(node => node.textContent ?? ''));

describe('the plan line', () => {
  for (const size of sizes) {
    test(`at ${size.name}: Add runtime, the account page, the runtime page`, async () => {
      const { context, page } = await open(size);
      // Add runtime on Copilot with the GLM key: the line, and the button works.
      await page.goto(at(add('copilot:glm')));
      await page.locator('[data-add-runtime]').first().waitFor({ timeout: 30_000 });
      await sleep(1500);
      say(`${size.name} add copilot+glm lines=${JSON.stringify(await lines(page))}`);
      await shot(page, `${size.name}-add-copilot`);
      const enabled = await page.locator('[data-change-submit]').isEnabled();
      say(`${size.name} add button enabled=${enabled}`);
      // The same key under OpenCode: no line.
      await page.goto(at(add('opencode:glm')));
      await page.locator('[data-add-runtime]').first().waitFor({ timeout: 30_000 });
      await sleep(1500);
      say(`${size.name} add opencode+glm lines=${JSON.stringify(await lines(page))}`);
      await shot(page, `${size.name}-add-opencode`);
      // Make the Copilot runtime (one press), then its page.
      await page.goto(at(add('copilot:glm')));
      await page.locator('[data-change-submit]').waitFor({ timeout: 30_000 });
      await page.locator('[data-change-submit]').click();
      await page.locator('[data-add-runtime-start]').waitFor({ timeout: 30_000 });
      await page.goto(at('/settings/runtimes/runtimes'));
      await page.locator('[data-runtime-row]').first().waitFor({ timeout: 30_000 });
      const names = await page.locator('[data-runtime-row]').evaluateAll(all => all.map(n => n.getAttribute('data-runtime-row')));
      say(`${size.name} rows=${JSON.stringify(names)}`);
      const copilot = names.find(name => name?.includes('copilot'));
      if (copilot !== undefined && copilot !== null) {
        await page.locator(`[data-runtime-row="${copilot}"]`).click();
        await page.locator('[data-runtime-page]').waitFor({ timeout: 30_000 });
        await sleep(1000);
        say(`${size.name} runtime page lines=${JSON.stringify(await lines(page))}`);
        await shot(page, `${size.name}-runtime-page`);
        // The account page.
        await page.locator('[data-runtime-credential]').click();
        await page.locator('[data-login-uses]').waitFor({ timeout: 30_000 });
        await sleep(1500);
        say(`${size.name} account page lines=${JSON.stringify(await lines(page))}`);
        await page.locator('[data-login-use-it-with]').scrollIntoViewIfNeeded();
        await shot(page, `${size.name}-account-use-it-with`);
      }
      expect(enabled).toBe(true);
      await context.close();
    });
  }
});

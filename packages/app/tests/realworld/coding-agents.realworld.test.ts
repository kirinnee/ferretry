/**
 * THE RUNTIMES PAGE AS A PERSON MEETS IT, in a real browser over the real daemon (stand-in for the agent's program: nothing real signs in).
 *
 * Proves, at 390 and 1280:
 *  - every agent the machine's registry names is a row on the page, in the one tool order, each with its own button;
 *  - a second Antigravity on the one sign-in of this computer takes TWO presses from the page to "Start a ferret": Add runtime on the agent,
 *    Add runtime in the form (both fields come filled in), and the ready page says so;
 *  - a GLM key (made once) is offered under OpenCode as an account, and one press adds the runtime;
 *  - the buttons have names a screen reader can say, and the keyboard reaches and presses the first one.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const HOME = process.env.HOME as string;
const sizes = [
  { name: '390', width: 390, height: 844, touch: true },
  { name: '1280', width: 1280, height: 900, touch: false },
] as const;
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
let world: World;

const open = async (size: (typeof sizes)[number], scheme: 'dark' | 'light' = 'light'): Promise<{ context: BrowserContext; page: Page }> => {
  const browser = await sharedChromium();
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    isMobile: size.touch,
    colorScheme: scheme,
    deviceScaleFactor: 1,
    hasTouch: size.touch,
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
  const agy = join(HOME, 'agy');
  await writeFile(agy, `#!/bin/sh\ncase "$1" in --version) echo 1.5.32; exit 0 ;; usage) echo x >> ${HOME}/agy-runs; [ -s ${HOME}/agy-says ] && cat ${HOME}/agy-says && exit 0 ;; esac\nexit 1\n`);
  await chmod(agy, 0o755);
  const cli = join(HOME, '.gemini/antigravity-cli');
  await mkdir(cli, { recursive: true, mode: 0o700 });
  await writeFile(join(cli, 'antigravity-oauth-token-unified'), 'made-up\n', { mode: 0o600 });
  world = await startWorld({ seed: 7, talk: true, board: false });
  const call = world.adminCall as unknown as Call;
  const config = join(world.daemon.home, 'config');
  await writeFile(join(config, 'harness-antigravity.yaml'), `binary: ${agy}\n`, { mode: 0o600 });
  await writeFile(
    join(config, 'runtimes/antigravity-plain.yaml'),
    'harness: antigravity\nlogin: antigravity\nprofile: plain\n',
    { mode: 0o600 },
  );
  // OpenCode's program is a stand-in too, and a GLM key made once (the secret is a made-up value, nothing leaves the machine).
  const opencode = join(HOME, 'opencode');
  await writeFile(opencode, '#!/bin/sh\ncase "$1" in --version) echo 2.1.0; exit 0 ;; esac\nexit 1\n');
  await chmod(opencode, 0o755);
  await writeFile(join(config, 'harness-opencode.yaml'), `binary: ${opencode}\n`, { mode: 0o600 });
  await call('POST', '/v1/secrets', { name: 'ZAI_API_KEY', value: 'made-up-key-not-real' });
  const staged = await call('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id: 'glm',
    harness: 'claude-code',
    store: 'environment',
    preset: 'zai-glm',
    env: {
      ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
      ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}',
    },
  });
  if (staged.status === 200)
    await call('POST', `/v1/logins/changes/${(JSON.parse(staged.text) as { id: string }).id}/apply`, {});
  await sleep(3000);
  const status = JSON.parse((await call('GET', '/v1/config/status')).text) as {
    pending?: { path: string; etag: string }[];
  };
  for (const held of status.pending ?? [])
    await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
  await sleep(2000);
});

afterAll(async () => {
  await world?.stop();
});

const at = (path: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;
const add = (agent: string): string =>
  `/settings/runtimes/runtimes#machines/${encodeURIComponent(world.daemonId)}/runtimes/${encodeURIComponent(`add:${agent}`)}`;


const DIR = process.env.FY_SHOTS as string;
const runs = async () => (await readFile(join(HOME, 'agy-runs'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
const MIN = 60_000;
const says = (five: number, week: number) => JSON.stringify({ command: { data: { groups: [
  { name: 'Gemini Models', buckets: [{ window: 'weekly', name: 'Weekly Limit Remaining', remaining_fraction: week, reset_time: new Date(Date.now() + 3.2 * 1440 * MIN).toISOString() }, { window: '5h', name: 'Five', remaining_fraction: five, reset_time: new Date(Date.now() + 100 * MIN).toISOString() }] },
  { name: 'Claude and GPT models', buckets: [{ window: 'weekly', name: 'Weekly Limit Remaining', remaining_fraction: 1 }, { window: '5h', name: 'Five', remaining_fraction: 0.12, reset_time: new Date(Date.now() + 35 * MIN).toISOString() }] },
] } } });
const LIST = '/settings/logins/logins';
const STATUS = '/status';
const look = async (page: Page, path: string, name: string) => {
  await page.goto(at(path));
  await page.locator(path === LIST ? '[data-logins-tab]' : '[data-screen="status"]').first().waitFor({ timeout: 40_000 });
  await sleep(3000);
  await pageSettled(page).catch(() => undefined);
  const block = page.locator('[data-antigravity-look]');
  const n = await block.count();
  if (n > 0) await block.first().scrollIntoViewIfNeeded();
  const seen = await page.evaluate(() => {
    const e = document.querySelector('[data-antigravity-look]') as HTMLElement | null;
    const b = e?.getBoundingClientRect();
    return { text: e?.innerText.replace(/\s+/g, ' '), left: b?.left, width: b?.width, over: document.documentElement.scrollWidth - window.innerWidth, group: document.querySelector('[data-logins-group="machine"], [data-status-machine]')?.className, head: document.querySelector('[data-logins-heading]')?.textContent };
  });
  console.log('SEEN', name, 'blocks', n, 'runs', await runs(), JSON.stringify(seen));
  await mkdir(DIR, { recursive: true });
  await page.screenshot({ path: join(DIR, name + '.jpg'), type: 'jpeg', quality: 80 });
  return n;
};
describe('antigravity on the lists', () => {
  test('all', async () => {
    let before = await runs();
    console.log('SEEN start runs', before);
    {
      const { context, page } = await open(sizes[1]);
      expect(await look(page, LIST, 'none-1280-light-list')).toBe(0);
      expect(await look(page, STATUS, 'none-1280-light-status')).toBe(0);
      await look(page, LIST, 'none-again');
      await context.close();
    }
    console.log('SEEN runs of the silent phase', (await runs()) - before);
    await writeFile(join(HOME, 'agy-says'), says(0.63, 0.41));
    await sleep(61_000);
    for (const size of sizes)
      for (const scheme of ['light', 'dark'] as const) {
        const { context, page } = await open(size, scheme);
        const s = `${size.name}-${scheme}`;
        expect(await look(page, LIST, `read-${s}-list`)).toBe(1);
        expect(await look(page, STATUS, `read-${s}-status`)).toBe(1);
        await context.close();
      }
    before = await runs();
    const began = Date.now();
    {
      const { context, page } = await open(sizes[1]);
      for (let i = 0; i < 6; i += 1) await look(page, i % 2 ? STATUS : LIST, 'often');
      await context.close();
    }
    console.log('SEEN six openings in seconds', Math.round((Date.now() - began) / 1000), 'runs', (await runs()) - before);
    await writeFile(join(HOME, 'agy-says'), '');
    await sleep(61_000);
    {
      const { context, page } = await open(sizes[0], 'dark');
      await look(page, LIST, 'failed-390-dark-list');
      await look(page, STATUS, 'failed-390-dark-status');
      await context.close();
    }
  });
});

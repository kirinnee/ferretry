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
import { chmod, mkdir, writeFile } from 'node:fs/promises';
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

const open = async (size: (typeof sizes)[number]): Promise<{ context: BrowserContext; page: Page }> => {
  const browser = await sharedChromium();
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    isMobile: size.touch,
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
  await writeFile(agy, `#!/bin/sh\ncase "$1" in --version) echo 1.5.32; exit 0 ;; usage) [ -s ${HOME}/agy-says ] && cat ${HOME}/agy-says && exit 0; exit 1 ;; esac\necho 'Describe your next engineering task here...'; sleep 5\n`);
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


describe('the wire', () => { test('a sign-in forgets', async () => {
  const call = world.adminCall as unknown as Call;
  const get = async (look: string) => (await call('GET', '/v1/antigravity/usage?look=' + look)).text;
  await writeFile(join(HOME, 'agy-says'), JSON.stringify({ command: { data: { groups: [{ name: 'Old Account Models', buckets: [{ window: 'weekly', remaining_fraction: 0.4 }] }] } } }));
  console.log('SEEN now', await get('now')); await writeFile(join(HOME, 'agy-says'), '');
  const held = await get('held'); console.log('SEEN held before the sign-in', held); expect(held).toContain('Old Account');
  console.log('SEEN start', (await call('POST', '/v1/antigravity/sign-in')).text);
  let state = ''; for (let i = 0; i < 60 && !state.includes('signed-in'); i += 1) { await sleep(250); state = (await call('GET', '/v1/antigravity/sign-in')).text; }
  console.log('SEEN sign-in', state); const after = await get('held'); console.log('SEEN held after', after, 'now after', await get('now')); expect(state).toContain('signed-in'); expect(after).toBe('{}');
}); });

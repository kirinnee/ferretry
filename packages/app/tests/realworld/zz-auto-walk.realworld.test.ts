/** THROWAWAY: Auto as a person meets it. The compiled daemon and client, a made-up model, the real app in a real browser. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const SHOTS = process.env.SHOTS as string;
let world: World;
let provider: ReturnType<typeof Bun.serve>;
let shell: string | undefined;
let asked = 0;
let ferret = '';
const folder = realpathSync(mkdtempSync(join(homedir(), 'garden-')));

const event = (name: string, data: Record<string, unknown>): string => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`;
const stream = (block: unknown, delta: unknown, stop: string): Response =>
  new Response(
    [
      event('message_start', { message: { id: 'm', model: 'fake', usage: { input_tokens: 10, output_tokens: 1 } } }),
      event('content_block_start', { index: 0, content_block: block }),
      event('content_block_delta', { index: 0, delta }),
      event('content_block_stop', { index: 0 }),
      event('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 6 } }),
      event('message_stop', {}),
    ].join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
const call = async (method: string, path: string, body?: unknown): Promise<any> => {
  const said = await world.adminCall(method, path, body);
  if (said.status >= 400) throw new Error(`${method} ${path} ${said.status} ${said.text.slice(0, 300)}`);
  return said.text === '' ? {} : JSON.parse(said.text);
};
const confirmAll = async (): Promise<string[]> => {
  const pending = ((await call('GET', '/v1/config/status')).pending ?? []) as { path: string; etag: string }[];
  for (const item of pending) await call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag });
  return pending.map(item => item.path);
};
/** The model runs one command; `what` says what a person was asked. */
const runs = async (command: string): Promise<{ what?: string; detail?: string } | undefined> => {
  const from = asked;
  shell = command;
  await call('POST', `/v1/ferrets/${ferret}/send`, { message: `Please go on with bed ${from}.` });
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const held = (await call('GET', `/v1/ferrets/${ferret}/prompt`)).permissionRequest;
    if (held != null && String(held.what ?? '').includes(command.slice(0, 12))) return held;
    if (asked > from + 1 && (await call('GET', `/v1/ferrets/${ferret}`)).state === 'idle') return undefined;
    await sleep(200);
  }
  throw new Error('neither a question nor an end');
};

const open = async (width: number, scheme: 'dark' | 'light'): Promise<{ context: BrowserContext; page: Page }> => {
  const browser = await sharedChromium();
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390,
    hasTouch: width === 390,
    deviceScaleFactor: width === 390 ? 2 : 1,
    colorScheme: scheme,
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
const at = (path: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;
const shot = async (page: Page, name: string, scheme: string): Promise<void> => {
  await page.evaluate(mode => {
    const root = document.documentElement;
    root.setAttribute('data-style', 'paint');
    root.setAttribute('data-palette', 'watercolour');
    root.setAttribute('data-mode', mode);
  }, scheme);
  await sleep(700);
  await page.screenshot({ path: join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 80 });
  console.log(`SHOT ${name}`);
};

beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', folder]);
  writeFileSync(join(folder, 'README.md'), 'A garden.\n');
  execFileSync('git', ['-C', folder, 'add', '-A']);
  execFileSync('git', ['-C', folder, '-c', 'user.name=a', '-c', 'user.email=a@example.test', 'commit', '-q', '-m', 'one']);
  provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const { pathname } = new URL(request.url);
      if (request.method === 'POST' && pathname === '/v1/messages') {
        await request.json();
        asked += 1;
        const command = shell;
        shell = undefined;
        if (command === undefined) return stream({ type: 'text', text: '' }, { type: 'text_delta', text: 'The beds are looked after.' }, 'end_turn');
        return stream(
          { type: 'tool_use', id: `t${asked}`, name: 'bash', input: {} },
          { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'Look after the beds' }) },
          'tool_use',
        );
      }
      if (pathname === '/v1/models') return Response.json({ data: [{ type: 'model', id: 'claude-haiku-4-5', display_name: 'claude-haiku-4-5' }], has_more: false });
      return new Response('{}', { status: 404 });
    },
  });
  world = await startWorld({ seed: 5, board: false, daemonBinary: process.env.FYD as string });
  writeFileSync(join(world.daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  for (let tried = 0; tried < 60; tried += 1) {
    if ((await confirmAll()).some(path => path.startsWith('limits'))) break;
    await sleep(500);
  }
  mkdirSync(join(world.daemon.home, '../user-home'), { recursive: true });
  await call('POST', '/v1/secrets', { name: 'GATEWAY_API_KEY', value: 'made-up-key-not-real' });
  const staged = await call('POST', '/v1/logins/changes', {
    kind: 'login.add',
    id: 'garden-key',
    harness: 'claude-code',
    store: 'environment',
    preset: 'custom-gateway',
    env: {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.port}`,
      ANTHROPIC_AUTH_TOKEN: '${secret:GATEWAY_API_KEY}',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: 'claude-haiku-4-5',
    },
  });
  await call('POST', `/v1/logins/changes/${staged.id}/apply`, {});
  await call('POST', '/v1/logins/garden-key/model-list/refresh', {});
  const change = { kind: 'runtime.put', name: 'ferretry-strict', credential: 'garden-key', profile: 'plain', createPlainProfile: true, harness: 'ferretry-strict', create: true };
  let proposal: any;
  try {
    proposal = await call('POST', '/v1/runtimes/proposals', { change });
  } catch {
    const { createPlainProfile: _none, ...rest } = change;
    proposal = await call('POST', '/v1/runtimes/proposals', { change: rest });
  }
  await call('POST', `/v1/runtimes/proposals/${proposal.id}/apply`, {});
  const runtime = (await call('GET', '/v1/runtimes')).runtimes.find((each: any) => each.harness === 'ferretry-strict').wrapper;
  const started = await call('POST', '/v1/ferrets', { folder, mode: 'interactive', prompt: 'Look after the beds.', runtime }).catch(async error => {
    await sleep(5000);
    console.log(`WHICH ${Bun.which('tmux')} ${Bun.which('fy')} ${Bun.which('git')}`);
    console.log((await readFile(join(world.daemon.home, 'logs/fyd.log'), 'utf8').catch(String)).split('\n').filter(line => !/slow to read|slice=|stalled/.test(line)).slice(-25).join('\n'));
    throw error;
  });
  ferret = started.id;
  const until = Date.now() + 60_000;
  while (Date.now() < until && !(asked > 0 && (await call('GET', `/v1/ferrets/${ferret}`)).state === 'idle')) await sleep(300);
});
afterAll(async () => {
  await world?.stop();
  await provider?.stop(true);
});

describe('Auto', () => {
  test('local work goes, a key asks with its reason, on the phone and beside it', async () => {
    expect(await runs('mkdir -p beds && echo three rows > beds/a.txt && cat beds/a.txt && rm -rf beds')).toBeUndefined();
    const held = await runs('cat .env');
    expect(held?.detail).toContain('It may show a key or a sign-in.');
    const phone = await open(390, 'dark');
    const desk = await open(1280, 'light');
    for (const [{ page }, width, scheme] of [[phone, 390, 'dark'], [desk, 1280, 'light']] as const) {
      await page.goto(at(`/ferrets/${ferret}/chat`));
      const card = page.locator('[data-permission-request]').first();
      await card.waitFor({ timeout: 60_000 }).catch(() => undefined);
      await shot(page, `ask-${width}-${scheme}`, scheme);
      expect(await card.innerText()).toContain('It may show a key or a sign-in.');
    }
    // Allowed on the phone: it goes away on the other device too.
    await phone.page.locator('[data-permission-option="1"]').first().click();
    await desk.page.locator('[data-permission-request]').first().waitFor({ state: 'detached', timeout: 30_000 });
    await sleep(2500);
    await shot(desk.page, 'answered-1280-light', 'light');
    await phone.context.close();
    await desk.context.close();
  });

  test('the switch: Ask every time counts at the next question; less asking waits for the owner', async () => {
    for (const [width, scheme] of [[390, 'dark'], [390, 'light'], [1280, 'dark'], [1280, 'light']] as const) {
      const { context, page } = await open(width, scheme);
      await page.goto(at('/settings/runtimes/agents'));
      const row = page.locator('[data-setting-row="Ferretry Strict"]').first();
      await row.waitFor({ timeout: 60_000 });
      await row.scrollIntoViewIfNeeded();
      await sleep(500);
      await shot(page, `switch-${width}-${scheme}`, scheme);
      expect(await row.locator('input:checked').getAttribute('value')).toBe('auto');
      if (width === 1280 && scheme === 'light') {
        await row.locator('label', { hasText: 'Ask every time' }).click();
        await sleep(2500);
        expect(await row.locator('input:checked').getAttribute('value')).toBe('ask');
        expect(await readFile(join(world.daemon.home, 'config/harness-ferretry.yaml'), 'utf8')).toContain('ask');
        const every = await runs('echo one row of beans');
        expect(every).toBeDefined();
        expect(every?.detail ?? '').not.toContain('It may');
        await row.locator('label', { hasText: 'Auto' }).click();
        await sleep(2500);
        await shot(page, 'held-1280-light', 'light');
      }
      await context.close();
    }
  });
});

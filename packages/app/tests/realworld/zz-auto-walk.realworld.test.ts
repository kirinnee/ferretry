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

const LINES = Array.from({ length: 108 }, (_none, at) => `  - bed: ${at + 1}, sown with beans and marigold`);
const LONG = [`mkdir -p beds`, `cat > beds/plan.yaml <<'PLAN'`, 'beds:', ...LINES, 'PLAN', 'wc -l beds/plan.yaml'].join('\n');

describe('a long request', () => {
  test('stands whole on the card; Allow waits for its end, on the phone and beside it; allowed, all of it runs', async () => {
    console.log(`LENGTH ${LONG.length}`);
    const held = await runs(LONG);
    expect(held?.what).toBe(LONG);
    const phone = await open(390, 'dark');
    const desk = await open(1280, 'light');
    for (const [{ page }, width, scheme] of [[phone, 390, 'dark'], [desk, 1280, 'light']] as const) {
      await page.goto(at(`/ferrets/${ferret}/chat`));
      const card = page.locator('[data-permission-request]').first();
      await card.waitFor({ timeout: 60_000 }).catch(() => undefined);
      await sleep(1500);
      await shot(page, `long-${width}-${scheme}`, scheme);
      const allow = card.locator('button[data-kind="allow"]').first();
      const deny = card.locator('button[data-kind="deny"]').first();
      const box = card.locator('section[aria-label="The whole request"]');
      expect(await box.textContent()).toBe(LONG);
      expect(await allow.isDisabled()).toBe(true);
      expect(await deny.isEnabled()).toBe(true);
      // Every answer stands inside the window, with no scrolling of the page.
      for (const button of [allow, deny]) {
        const place = (await button.boundingBox())!;
        console.log(`ANSWER ${width} ${JSON.stringify(place)}`);
        expect(place.y + place.height).toBeLessThanOrEqual(width === 390 ? 844 : 900);
        expect(place.y).toBeGreaterThanOrEqual(0);
      }
      const size = await box.evaluate(element => [element.clientHeight, element.scrollHeight, element.clientWidth, element.scrollWidth]);
      console.log(`BOX ${width} ${size.join(' ')}`);
      expect(size[1]!).toBeGreaterThan(size[0]!);
      expect(size[3]!).toBeLessThanOrEqual(size[2]! + 1);
      // As a person does it: the wheel, or the End key on the box.
      if (width === 1280) {
        await box.hover();
        for (let turn = 0; turn < 40 && (await allow.isDisabled()); turn += 1) {
          await page.mouse.wheel(0, 240);
          await sleep(60);
        }
      } else {
        // A finger on the box, as on a phone.
        const place = (await box.boundingBox())!;
        const session = await page.context().newCDPSession(page);
        const x = Math.round(place.x + place.width / 2);
        const from = Math.round(place.y + place.height - 20);
        const finger = async (way: number): Promise<void> => {
          await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] });
          for (let moved = 0; moved < way; moved += 20) {
            await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from - moved - 20 }] });
            await sleep(16);
          }
          await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await sleep(120);
        };
        const top = async (): Promise<number> => await box.evaluate(element => element.scrollTop);
        console.log(
          'FINGER on ' +
            (await page.evaluate(
              ([px, py]) => {
                const said: string[] = [];
                for (let el = document.elementFromPoint(px!, py!); el !== null; el = el.parentElement)
                  said.push(el.tagName + '.' + String(el.className).slice(0, 24) + ':' + getComputedStyle(el).touchAction + ':' + getComputedStyle(el).overflowY);
                return said.slice(0, 9).join(' < ');
              },
              [x, from],
            )),
        );
        await finger(260);
        await sleep(300);
        console.log(`FINGER half way ${await top()}`);
        expect(await top()).toBeGreaterThan(100);
        expect(await allow.isDisabled()).toBe(true);
        for (let turn = 0; turn < 60 && (await allow.isDisabled()); turn += 1) {
          await finger(260);
          if (turn % 5 === 0) console.log(`FINGER ${turn} ${await top()}`);
        }
        console.log(`FINGER end ${await top()}`);
      }
      await sleep(600);
      expect(await allow.isEnabled()).toBe(true);
      await shot(page, `long-read-${width}-${scheme}`, scheme);
    }
    const before = asked;
    await phone.page.locator('[data-permission-request] button[data-kind="allow"]').first().click();
    await desk.page.locator('[data-permission-request]').first().waitFor({ state: 'detached', timeout: 30_000 });
    const until = Date.now() + 30_000;
    while (asked === before && Date.now() < until) await sleep(200);
    // Exactly that text ran: the file holds every sign of it, and nothing more.
    expect(await readFile(join(folder, 'beds/plan.yaml'), 'utf8')).toBe(`${['beds:', ...LINES].join('\n')}\n`);
    await phone.context.close();
    await desk.context.close();
  });

  test('a short one stands bare in the sentence', async () => {
    const held = await runs('wc -l beds/plan.yaml');
    expect(held?.what).toBe('wc -l beds/plan.yaml');
    const { context, page } = await open(390, 'light');
    await page.goto(at(`/ferrets/${ferret}/chat`));
    const card = page.locator('[data-permission-request]').first();
    await card.waitFor({ timeout: 60_000 });
    await sleep(1500);
    await shot(page, 'short-390-light', 'light');
    expect(await card.locator('button[data-kind="allow"]').first().isEnabled()).toBe(true);
    await context.close();
  });
});

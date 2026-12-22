/** SCRATCH MEASUREMENT: where the shared browser's first picture spends its time. Never merged. */
import { appendFileSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { afterAll, beforeAll, setDefaultTimeout, test } from 'bun:test';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';
import { LEAD_FERRET } from './bad-network/seed.ts';
import { type World, startWorld } from './bad-network/world.ts';

setDefaultTimeout(3 * 60 * 60_000);
const OUT = '/tmp/fy-slow';
const RUNS = Number(process.env.SP_RUNS ?? '5');
const PLAN = (process.env.SP_PLAN ?? 'heavy:2').split(',');
const CAP = Number(process.env.SP_CAP ?? '50000');
const say = (line: string): void => console.error(`SP ${new Date().toISOString().slice(11, 19)} ${line}`);
const record = (value: unknown): void => appendFileSync(`${OUT}/results.jsonl`, `${JSON.stringify(value)}\n`);

const HEAVY = [
  'https://developer.mozilla.org/en-US/',
  'https://github.com/oven-sh/bun',
  'https://www.python.org/',
  'https://go.dev/',
  'https://svelte.dev/',
  'https://en.wikipedia.org/wiki/Main_Page',
  'https://www.mozilla.org/en-US/',
  'https://developer.mozilla.org/en-US/docs/Web/JavaScript',
  'https://github.com/sveltejs/svelte',
  'https://docs.python.org/3/library/index.html',
  'https://go.dev/doc/',
  'https://svelte.dev/docs/svelte/overview',
  'https://en.wikipedia.org/wiki/Web_browser',
  'https://www.mozilla.org/en-US/about/',
  'https://developer.mozilla.org/en-US/docs/Web/CSS',
  'https://github.com/golang/go',
  'https://www.python.org/downloads/',
  'https://en.wikipedia.org/wiki/JavaScript',
];
const BIG = Array.from({ length: 1500 }, (_, i) => `<div class=a><p>row <b>${i}</b> <a href="#${i}">link</a></p></div>`).join('');
const html = (path: string): string => {
  const [, kind, n] = path.split('/');
  const head = `<!doctype html><title>${kind} ${n}</title><h1>${kind} ${n}</h1>`;
  if (kind === 'big') return head + BIG;
  if (kind === 'churn')
    return `${head}<div id=x></div><script>let i=0;setInterval(()=>{const d=document.createElement('div');d.textContent=String(i++);x.replaceChildren(d)},${process.env.SP_CHURN ?? '1000'})</script>`;
  return `${head}<p>A still page.</p>`;
};

let world: World;
let local: ReturnType<typeof Bun.serve>;
let context: BrowserContext;

const act = async (body: unknown): Promise<{ status: { pages?: { id: string; title: string; url: string }[] }; result?: { actedPageId?: string } }> => {
  const answer = await world.adminCall('POST', `/v1/ferrets/${LEAD_FERRET}/browser`, body);
  if (answer.status !== 200) throw new Error(`${JSON.stringify(body)} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
  return JSON.parse(answer.text);
};
const ferretUrl = (): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${LEAD_FERRET}/chat`;

/** In the page: the first moment each thing is on screen, epoch ms. */
const eye = (): void => {
  const seen: Record<string, number> = { nav: Date.now() };
  const shown: { t: number; url: string }[] = [];
  (window as unknown as { spShown: typeof shown }).spShown = shown;
  let last = '';
  (window as unknown as { spSeen: typeof seen }).spSeen = seen;
  const mark = (key: string, on: boolean): void => {
    if (on && seen[key] === undefined) seen[key] = Date.now();
  };
  const look = (): void => {
    mark('side', document.querySelector('[data-ferret-side]') !== null);
    mark('chips', document.querySelector('[data-phone-chip^="browsers.browser:"]') !== null);
    const canvas = document.querySelector('.fy-remote-browser-canvas');
    mark('panel', canvas !== null);
    mark('waiting', canvas?.textContent?.includes('Waiting for the first frame') === true);
    mark('stopped', document.querySelector('[data-display-state="stopped"]') !== null);
    const image = document.querySelector<HTMLImageElement>('img[alt="Live remote browser frame"]');
    mark('picture', image !== null && image.complete && image.naturalWidth > 0);
    if (image !== null && image.complete && image.naturalWidth > 0 && image.src !== last) {
      last = image.src;
      if (shown.length < 60) shown.push({ t: Date.now(), url: [...document.querySelectorAll<HTMLInputElement>('[data-ferret-side] input')].map(e => e.value).join('|').slice(0, 120) });
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};

const shot = async (page: Page, name: string): Promise<void> => {
  await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 45 }).catch(() => undefined);
};

beforeAll(async () => {
  world = await startWorld({ seed: 1, board: false, relay: process.env.SP_RELAY !== '0' });
  local = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: r => new Response(html(new URL(r.url).pathname), { headers: { 'content-type': 'text/html' } }) });
  const browser = await sharedChromium();
  context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'allow' });
  const page = await context.newPage();
  const target = await world.pairTarget();
  try {
    await page.goto(target.url);
    await page.evaluate(f => {
      window.location.hash = f;
    }, target.fragment);
    await pageSettled(page);
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.waitForFunction(() => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null, null, { timeout: 60_000 });
    const offer = page.locator('[data-first-passkey-offer]');
    if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    await page.waitForTimeout(3000);
  } catch {
    throw new Error('pairing failed');
  }
  await page.getByRole('button', { name: 'Not now' }).first().click({ timeout: 3000 }).catch(() => undefined);
  await page.close();
  say('paired');
}, 900_000);
afterAll(async () => {
  local?.stop(true);
  await act({ action: 'stop' }).catch(() => undefined);
  await world?.stop();
});

test('slow picture', async () => {
  for (const item of PLAN) {
    const [kind = 'light', many = '2', variant = ''] = item.split(':');
    const count = Number(many);
    await act({ action: 'stop' }).catch(() => undefined);
    await Bun.sleep(1500);
    writeFileSync(`${OUT}/variant`, variant);
    const ids: string[] = [];
    const urls: string[] = [];
    for (let i = 0; i < count; i += 1) {
      // `mixed`: the page that is watched is a still local one, the others are the real sites.
      const url = kind === 'heavy' ? HEAVY[i] : kind === 'mixed' && i > 0 ? HEAVY[i] : `http://127.0.0.1:${local.port}/${kind === 'mixed' ? 'light' : kind}/${i}`;
      const at = Date.now();
      urls.push((url ?? '').replace(/^https?:\/\//, '').replace(/\/$/, ''));
      await act({ action: 'new-page', url }).catch(error => say(`open ${url}: ${String(error).slice(0, 200)}`));
      const listed = JSON.parse((await world.adminCall('GET', `/v1/ferrets/${LEAD_FERRET}/browser`)).text) as { pages: { id: string }[] };
      for (const each of listed.pages) if (!ids.includes(each.id)) ids.push(each.id);
      record({ kind: 'opened', plan: item, url, ms: Date.now() - at });
    }
    say(`${item}: ${ids.length} pages open`);
    await Bun.sleep(12_000);
    const page = await context.newPage();
    let sockets: { t: number; first?: number; closed?: number }[] = [];
    page.on('websocket', socket => {
      const one: { t: number; first?: number; closed?: number } = { t: Date.now() };
      sockets.push(one);
      socket.on('framereceived', () => void (one.first ??= Date.now()));
      socket.on('close', () => void (one.closed = Date.now()));
    });
    await page.addInitScript(eye);
    await page.addInitScript(hold => window.localStorage.setItem('spHold', hold), variant.includes('h') ? '1' : '0');
    await page.goto(ferretUrl());
    const chip = page.locator(`[data-phone-chip="browsers.browser:${ids[0]}"]`);
    if (!(await page.locator('[data-ferret-side]').isVisible().catch(() => false))) {
      await page.waitForTimeout(6000);
      await shot(page, `first-${kind}-${count}`);
    }
    if (!(await chip.isVisible().catch(() => false))) await page.getByRole('button', { name: /side panel/i }).first().click({ timeout: 5000 }).catch(e => say(String(e).slice(0, 200)));
    await chip.waitFor({ timeout: 60_000 }).catch(async () => {
      await shot(page, `nochip-${kind}-${count}`);
      say(`no chip; chips: ${await page.evaluate(() => [...document.querySelectorAll('[data-phone-chip]')].map(e => e.getAttribute('data-phone-chip')).join(' '))}`);
    });
    await chip.click();
    await page.locator('img[alt="Live remote browser frame"]').waitFor({ timeout: CAP }).catch(() => say('warm-up: no picture'));
    await page.waitForTimeout(30_000);
    for (let run = 1; run <= RUNS; run += 1) {
      world.resetCounters();
      sockets = [];
      const start = Date.now();
      await page.reload({ waitUntil: 'commit' });
      let clicked = 0;
      let opened = 0;
      let problem: string | undefined;
      try {
        const side = page.getByRole('button', { name: /side panel/i }).first();
        await side.or(chip).first().waitFor({ timeout: 60_000 });
        if (!(await chip.isVisible())) await side.click();
        opened = Date.now();
        await chip.waitFor({ timeout: 60_000 });
        await chip.click();
        clicked = Date.now();
        await page.waitForFunction(want => {
          const w = window as unknown as { spShown: { t: number; url: string }[]; spSeen: Record<string, number> };
          const hit = w.spShown.find(s => s.url.replace(/^https?:\/\//, '').replace(/\/$/, '').includes(want));
          if (hit !== undefined) w.spSeen.own = hit.t;
          return hit !== undefined;
        }, urls[0] ?? '', { timeout: CAP, polling: 50 });
      } catch (error) {
        problem = String(error).split('\n')[0]?.slice(0, 160);
      }
      const seen = await page.evaluate(() => (window as unknown as { spSeen: Record<string, number> }).spSeen);
      const end = Date.now();
      const routes = world.routeEntries().filter(r => r.route.includes('/browser'));
      const shown = await page.evaluate(() => (window as unknown as { spShown: unknown[] }).spShown);
      const frames = await page.evaluate(() => (window as unknown as { spFrames?: unknown[] }).spFrames ?? []);
      record({ shown, frames, kind: 'run', plan: item, run, start, opened, clicked, end, seen, problem, load: loadavg(), watched: ids[0], routes, sockets });
      const rel = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v - start]));
      say(`${item} run ${run}: open ${opened - start} click ${clicked - start} ANY ${(seen.picture ?? 0) - clicked} OWN ${(seen.own ?? 0) - clicked} ${JSON.stringify(rel)} ${problem ?? ''} load ${loadavg()[0]?.toFixed(1)} browser-routes ${routes.length} sockets ${sockets.length}`);
      if (run === 1) await shot(page, `run1-${kind}-${count}`);
      if (problem !== undefined) await shot(page, `problem-${kind}-${count}-${run}`);
      // The relay takes 30 new sockets a minute: runs are spaced so that limit is never what is measured.
      await page.waitForTimeout(problem === undefined ? 20_000 : 25_000);
    }
    await page.close();
    await Bun.sleep(20_000);
  }
});

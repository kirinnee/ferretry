// A probe, never part of a build that ships: does the chat open at every load, on any version.
/** THE WHOLE WAY, once: a ferret sends a face, the preview, "Use this look", the face over the app, a press, the real chat, Normal look. */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { CLEAN, PROFILE_A } from '../../../../scripts/test/shaper/index.ts';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(600_000);
/** Each row ends itself: at bun's own limit the machine and the browser are ended too, and every row after it falls with it. */
const bounded =
  (body: () => Promise<void>, minutes = 4) =>
  async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = new Promise<never>((_, no) => {
      timer = setTimeout(() => no(new Error(`over ${minutes} minutes`)), minutes * 60_000);
    });
    try {
      await Promise.race([body(), over]);
    } finally {
      clearTimeout(timer);
    }
  };
const shots = process.env.FY_FACE_SHOTS_DIR ?? '/tmp/face-shots';
const starters = new URL('./', import.meta.url).pathname;
let world: World;
let page: Page;
const broken: string[] = [];
let context: Awaited<ReturnType<World['phone']>>['context'];
const heard: string[] = [];
const lines: { closed: number; came: number; last: number; opened: number; sent: number; sentLast: number; to: string }[] = [];
/** React's own books: which boundaries still show their fallback, and whether the root has work that waits, was put off or was woken. */
const books = async (): Promise<unknown> =>
  await page.evaluate(() => {
    type Fiber = { tag: number; type: unknown; memoizedState: unknown; memoizedProps: Record<string, unknown> | null; lanes: number; childLanes: number; child: Fiber | null; sibling: Fiber | null; return: Fiber | null };
    const host = [...document.querySelectorAll('*')].find(one => Object.keys(one).some(key => key.startsWith('__reactContainer$')));
    if (host === undefined) return 'no root';
    const top = (host as unknown as Record<string, Fiber>)[Object.keys(host).find(key => key.startsWith('__reactContainer$')) as string] as Fiber & { stateNode: Record<string, unknown> };
    const root = top.stateNode;
    const waits: unknown[] = [];
    const queue: (Fiber | null)[] = [(root.current as Fiber).child];
    while (queue.length > 0) {
      const one = queue.pop();
      if (one === null || one === undefined) continue;
      if (one.tag === 13 && one.memoizedState !== null) {
        const up: string[] = [];
        for (let above = one.return; above !== null && up.length < 6; above = above.return) if (typeof above.type === 'function') up.push(((above.type as { displayName?: string; name: string }).displayName ?? (above.type as { name: string }).name) + (typeof above.memoizedProps?.plugin === 'string' ? `:${above.memoizedProps.plugin}/${String(above.memoizedProps.id)}` : '') + (typeof above.memoizedProps?.title === 'string' ? `:${above.memoizedProps.title}` : ''));
        waits.push({ childLanes: one.childLanes, lanes: one.lanes, up });
      }
      queue.push(one.sibling, one.child);
    }
    const of = (key: string) => root[key];
    return { callback: of('callbackNode') !== null, expired: of('expiredLanes'), pending: of('pendingLanes'), pinged: of('pingedLanes'), priority: of('callbackPriority'), suspended: of('suspendedLanes'), waits: waits.slice(0, 8) };
  });
const missed: [string, string, string][] = [];
/** Asked for and not answered yet: since when. */
const open = new Map<unknown, number>();

const listen = (): void => {
  page.on('console', message => {
    // A part of the app that could not start is only a warning: then the page goes on by a side way, and this walk proves nothing.
    if (message.text().includes('could not set up')) broken.push(message.text().slice(0, 300));
    if (message.type() === 'error') heard.push(message.text().slice(0, 300));
  });
  // A file asked for and not got, with its moment: one that failed ONCE is kept as failed by Chrome for the whole life of the page.
  page.on('requestfailed', request => missed.push([new Date().toISOString().slice(14, 23), request.url().split('/').at(-1)?.slice(0, 50) ?? '', request.failure()?.errorText ?? '']));
  page.on('request', request => void open.set(request, Date.now()));
  page.on('requestfinished', request => void open.delete(request));
  page.on('requestfailed', request => void open.delete(request));
  page.on('websocket', one => {
    const line = { closed: 0, came: 0, last: 0, opened: Date.now(), sent: 0, sentLast: 0, to: one.url().replace(/[A-Za-z0-9_-]{20,}/gu, '…').slice(0, 80) };
    lines.push(line);
    one.on('framereceived', () => { line.came += 1; line.last = Date.now(); });
    one.on('framesent', () => { line.sent += 1; line.sentLast = Date.now(); });
    one.on('close', () => { line.closed = Date.now(); });
  });
  page.on('pageerror', error => heard.push(`page error: ${error.message.slice(0, 300)}`));
};
/** A laptop: no phone anywhere in it. In a phone made wide the mouse does not reach a sealed frame. */
let phone: { page: Page; context: typeof context };
let wide: typeof phone | undefined;
const laptop = async (width: number, height: number): Promise<void> => {
  if (wide !== undefined) {
    ({ context, page } = wide);
    return;
  }
  const browser = context.browser();
  if (browser === null) throw new Error("no browser");
  context = await browser.newContext({ serviceWorkers: "allow", viewport: { height, width } });
  await context.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  page = await context.newPage();
  wide = { context, page };
  listen();
  await pair();
};
/** `FY_FACE_WEBKIT_WS`: the same walk in WebKit, a browser that runs already (its Playwright: `FY_FACE_WEBKIT_PLAYWRIGHT`). Without it Chromium. */
const webkitAt = process.env.FY_FACE_WEBKIT_WS ?? '';
const firstPhone = async (): Promise<typeof phone> => {
  if (webkitAt === '') return await world.phone();
  const { webkit } = (await import(process.env.FY_FACE_WEBKIT_PLAYWRIGHT ?? 'playwright-core')) as typeof import('playwright-core');
  const browser = await webkit.connect(webkitAt);
  say('browser', { name: 'webkit', version: browser.version() });
  const own = await browser.newContext({ hasTouch: true, isMobile: true, serviceWorkers: 'allow', viewport: { height: 844, width: 390 } });
  return { context: own, page: await own.newPage() };
};
/** Pairs one more window with the machine, as a person does, and makes it the page of the walk. */
const pair = async (): Promise<void> => {
  const target = await world.pairTarget();
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  const began = Date.now();
  await pageSettled(page, 60_000).catch(async error => {
    // Never the code, never a picture of this page: headings and buttons only.
    const said = await page.locator('h1, h2, [role=alert], [role=status], button').allInnerTexts();
    say('the page that pairs did not come', { path: new URL(page.url()).pathname, said: said.map(one => one.replaceAll(target.code, '[code]').slice(0, 120)) });
    throw error;
  });
  say('the page that pairs came', { ms: Date.now() - began });
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 90_000 }).catch(async () => {
    const said = await page.locator('h1, h2, [role=alert], [role=status], button').allInnerTexts();
    throw new Error(`not paired; the page says: ${JSON.stringify(said.map(one => one.replaceAll(target.code, '[code]').slice(0, 120)))}`);
  });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
};

beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  // The chat's rows come from the daemon's second process, which only a compiled one starts.
  world = await startWorld({ board: false, seed: 11, talk: true, daemonBinary: process.env.FY_FACE_FYD ?? '' });
  phone = await firstPhone();
  ({ context, page } = phone);
  await context.addInitScript(() => performance.setResourceTimingBufferSize(10_000));
  await pair();
  // What waits on the person before anything is done: the face is hidden while something that is not a question does.
  const open = await world.adminCall('GET', '/v1/agenda/open');
  const requests = await world.adminCall('GET', '/v1/requests');
  say('waits', { open: open.text.slice(0, 700), requests: requests.text.slice(0, 700) });
  for (const { id } of ((JSON.parse(requests.text) as { rows?: { id: string }[] }).rows ?? [])) {
    const ended = await world.adminCall('POST', `/v1/requests/${encodeURIComponent(id)}/end`, { reason: 'reset' });
    say('ended', { id, says: ended.text.slice(0, 200), status: ended.status });
  }
  listen();
});
afterAll(async () => {
  console.log('CONSOLE', JSON.stringify([...new Set(heard)].slice(0, 20)));
  await world?.stop();
});

const size = async (width: number, height: number, touch: boolean): Promise<void> => {
  // How busy the computer is that walks: a lost press on a calm one is a fault, whatever a busy one does.
  say('load', (await Bun.file('/proc/loadavg').text().catch(() => '')).split(' ').slice(0, 3));
  if (!touch) return await laptop(width, height);
  ({ context, page } = phone);
  await page.setViewportSize({ height, width });
  if (webkitAt !== '') return;
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: touch });
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    deviceScaleFactor: 1,
    height,
    mobile: touch,
    // A phone held upright stays upright when its keyboard takes half of the window: only the window gets lower.
    screenHeight: 844,
    screenOrientation: { angle: 0, type: "portraitPrimary" },
    screenWidth: 390,
    width,
  });
};
let step = 0;
const shot = async (name: string): Promise<void> => {
  step += 1;
  await page.screenshot({ path: `${shots}/${String(step).padStart(2, '0')}-${name}.jpg`, quality: 78, type: 'jpeg' });
};
const say = (what: string, value: unknown): void => console.log(`WALK ${what}: ${JSON.stringify(value)}`);
const layer = () => page.locator('.fy-face[data-visible]');
const stuck = async (): Promise<unknown> => ({
  heard: heard.slice(-8),
  missed: missed.slice(-12),
  waiting: [...open].slice(-12).map(([one, since]) => [(one as { url(): string }).url().split('/').at(-1)?.slice(0, 50), Date.now() - since]),
  ...(await page.evaluate(() => {
    const files = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    return {
      files: files.length,
      last: files.slice(-6).map(one => [one.name.split('/').at(-1)?.slice(0, 50), Math.round(one.startTime), Math.round(one.duration), one.responseStatus]),
      now: Math.round(performance.now()),
      path: location.pathname.slice(0, 20),
      worker: navigator.serviceWorker?.controller?.state ?? 'none',
      words: document.body.innerText.slice(0, 300),
    };
  })),
});
const moduleState = async (): Promise<unknown> =>
  await page.evaluate(async () => {
    const urls = performance.getEntriesByType('resource').map(one => one.name).filter(one => /\/assets\/[^/]*\.js$/u.test(one));
    const slow: string[] = [];
    await Promise.all(urls.map(async url => {
      const said = await Promise.race([import(url).then(() => 'in', () => 'failed'), new Promise<string>(done => setTimeout(() => done('never'), 4_000))]);
      if (said !== 'in') slow.push(`${said} ${url.split('/').at(-1)}`);
    }));
    return { asked: urls.length, notIn: slow.slice(0, 12) };
  });
/** Every file of the app this page was given. */
const filesOf = async (): Promise<string[]> => await page.evaluate(() => performance.getEntriesByType('resource').map(one => new URL(one.name).pathname).filter(one => one.startsWith('/assets/')));
/** What a page that opened had and this one lacks: does it come when asked for now, as a file and as a part of the app; and does every sheet of styles stand. */
const lacks = async (whole: readonly string[]): Promise<unknown> => {
  const has = new Set(await filesOf());
  const lack = whole.filter(one => !has.has(one));
  const asked = await page.evaluate(async names => {
    const within = async (work: Promise<unknown>): Promise<string> => await Promise.race([work.then(() => 'in', error => `failed ${String(error).slice(0, 80)}`), new Promise<string>(done => setTimeout(() => done('NEVER in 5 s'), 5_000))]);
    return await Promise.all(names.slice(0, 30).map(async one => [one.split('/').at(-1), await within(fetch(one).then(got => got.arrayBuffer())), /\.js$/u.test(one) ? await within(import(one)) : '-']));
  }, lack);
  const sheets = await page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')].map(one => [(one as HTMLLinkElement).href.split('/').at(-1), (one as HTMLLinkElement).sheet === null ? 'NO SHEET' : 'stands']));
  return { asked, has: has.size, lacks: lack.length, sheets: { bad: sheets.filter(one => one[1] !== 'stands'), n: sheets.length }, whole: whole.length };
};
const editorIn = async (ms: number): Promise<boolean> => await page.locator('[data-live-editor]').first().waitFor({ timeout: ms }).then(() => true, () => false);
test('probe answers', async () => {
  const garden = await Bun.file(new URL('./probe-garden.html', import.meta.url)).text();
  for (let n = 0; n < 8; n += 1) world.talk?.transcript.append([`Here is your new look number ${n}.\n\n\`\`\`fy-render\ntype: html\nalt: garden\n---\n${garden.replace('</title>', ` ${n}</title>`)}\n\`\`\`\n`]);
  await Bun.sleep(3_000);
  const rows = await world.adminCall('GET', '/v1/ferrets/' + TALK_FERRET + '/conversation-rows');
  say('probe answers', { bytes: rows.text.length, status: rows.status, there: (rows.text.match(/new look number/gu) ?? []).length });
  expect(rows.text).toContain('new look number 7');
});
for (const [name, width, height, touch] of [['1280', 1280, 800, false], ['390', 390, 844, true]] as const)
  test(`probe plain loads ${name}`, bounded(async () => {
    await size(width, height, touch);
    const took: number[] = [];
    const never: number[] = [];
    let whole: string[] = [];
    for (let turn = 1; turn <= 100; turn += 1) {
      const began = Date.now();
      await page.goto(chatUrl(world));
      if (await editorIn(20_000)) {
        took.push(Date.now() - began);
        if (turn % 10 === 1 || whole.length === 0) {
          await page.waitForTimeout(1_500);
          const now = await filesOf();
          if (now.length > whole.length) whole = now;
        }
        continue;
      }
      never.push(turn);
      if (never.length === 1) await shot(`${name}-stuck`);
      say(`probe ${name} ${turn} stuck`, { ...((await stuck()) as object), books: await books(), lines: lines.filter(one => one.opened >= began - 1_000).map(one => ({ ...one, closed: one.closed === 0 ? 0 : one.closed - began, last: one.last - began, opened: one.opened - began, sentLast: one.sentLast - began })), modules: await moduleState() });
      say(`probe ${name} ${turn} files`, await lacks(whole));
      const byAsking = await editorIn(1_000);
      await page.setViewportSize({ height, width: width - 1 });
      const byResize = byAsking || (await editorIn(3_000));
      await page.setViewportSize({ height, width });
      say(`probe ${name} ${turn} came`, { byAsking, byOnePixel: byResize });
      await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
      const byFocus = byResize || (await editorIn(3_000));
      say(`probe ${name} ${turn} books after it`, await books());
      say(`probe ${name} ${turn} woken`, { byFocus, byResize, later: byFocus || (await editorIn(20_000)) });
      if (never.length >= 3) break;
    }
    took.sort((a, b) => a - b);
    say(`probe plain loads ${name}`, { loads: took.length + never.length, median: took[Math.floor(took.length / 2)], never, slowest: took.at(-1) });
  }, 9.5));

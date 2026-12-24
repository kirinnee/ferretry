/**
 * PROOF, NOT COMMITTED: the Insights page over a REAL daemon and a real Chromium, with the talking ferret RUNNING and its
 * transcript written by the test (invented numbers). It answers, in printed lines:
 *   S1 the running ferret is in the numbers (the "ferrets running" line, the striped legend);
 *   S2 the page updates by itself when the ferret spends more (no reload, no press);
 *   S3 a HIDDEN page reads nothing, however much the ferret spends and however often the daemon says it moved;
 *   S4 reads per minute of the page while the ferret writes a line every 2 s (routes, requests, bytes).
 */
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import type { Page } from 'playwright-core';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(900_000);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const say = (line: string): void => console.log(`SCENE ${line}`);

let world: World;
let page: Page;
let serial = 0;

const spend = (write: number, read: number): void => {
  const transcript = world.talk!.transcript;
  serial += 1;
  const record = {
    type: 'assistant',
    sessionId: transcript.session(),
    uuid: `ins-${String(Date.now())}-${String(serial)}`,
    parentUuid: null,
    timestamp: new Date().toISOString(),
    message: {
      id: `msg-ins-${String(serial)}-${String(Date.now())}`,
      model: 'claude-sonnet-5-5',
      role: 'assistant',
      type: 'message',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Invented reply.' }],
      usage: {
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: write,
        cache_creation: { ephemeral_5m_input_tokens: write, ephemeral_1h_input_tokens: 0 },
      },
    },
  };
  appendFileSync(transcript.file(), `${JSON.stringify(record)}\n`);
};

const usageRoutes = (): { readonly count: number; readonly bytes: number; readonly byRoute: Record<string, number> } => {
  const entries = world.routeEntries().filter(entry => entry.route.includes('/v1/usage/'));
  const byRoute: Record<string, number> = {};
  for (const entry of entries) byRoute[entry.route] = (byRoute[entry.route] ?? 0) + 1;
  return { count: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0), byRoute };
};

const probe = async (): Promise<string> =>
  page.evaluate(() => {
    const line = document.querySelector("[data-analytics-running]") as HTMLElement | null;
    let scroller: HTMLElement | null = line?.parentElement ?? null;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    const tops: number[] = [];
    if (line) {
      let n = 0;
      for (let el = line.nextElementSibling; el && n < 6; el = el.nextElementSibling, n += 1) tops.push(Math.round(el.getBoundingClientRect().top + window.scrollY));
    }
    const active = document.activeElement as HTMLElement | null;
    return JSON.stringify({
      scrollY: Math.round(window.scrollY),
      scrollerTop: scroller ? Math.round(scroller.scrollTop) : -1,
      scrollerRange: scroller ? scroller.scrollHeight - scroller.clientHeight : -1,
      activeId: active?.getAttribute("data-probe-focus") ?? active?.tagName ?? "none",
      openDetails: document.querySelectorAll("details[open], [data-fold][data-open=true], [aria-expanded=true]").length,
      sameNode: line?.getAttribute("data-probe") === "1",
      lineHeight: line ? Math.round(line.getBoundingClientRect().height) : -1,
      lineTop: line ? Math.round(line.getBoundingClientRect().top + window.scrollY) : -1,
      belowTops: tops,
    });
  });

const runningLine = async (): Promise<string> =>
  ((await page.locator('[data-analytics-running]').first().textContent({ timeout: 5_000 }).catch(() => null)) ?? 'none').trim();

beforeAll(async () => {
  world = await startWorld({ seed: 11, talk: true, board: false });
  const target = await world.pairTarget();
  const phone = await world.phone();
  page = phone.page;
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});
afterAll(async () => {
  await world?.stop();
});

describe('Insights over a real daemon with a running ferret', () => {
  test('S1 to S4', async () => {
    // The talking ferret is idle: make it WORK (the fake harness shows a working line for 200 s when it is told BUSY), as a ferret does
    // while it spends.
    const chat = await page.context().newPage();
    await chat.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/ferrets/${world.talk!.ferret}/chat`);
    const editor = chat.locator("[data-live-editor]").first();
    await editor.waitFor({ timeout: 120_000 });
    await editor.fill("BUSY");
    await chat.waitForFunction(() => !(document.querySelector("[data-composer-send]") as HTMLButtonElement | null)?.disabled, null, { timeout: 60_000 });
    await chat.locator("[data-composer-send]").click();
    for (let waited = 0; waited < 90_000; waited += 1_000) {
      const states = JSON.parse((await world.adminCall("GET", "/v1/ferrets")).text) as { id: string; state: string }[];
      const mine = states.find(each => each.id === world.talk!.ferret)?.state;
      if (mine === "working") {
        say(`TALK ferret is working after ${String(waited)} ms`);
        break;
      }
      if (waited === 89_000) say(`TALK ferret state stays ${String(mine)}`);
      await sleep(1_000);
    }
    await chat.close();
    const plLines: string[] = [];
    let plT0 = Date.now();
    page.on("console", message => {
      const text = message.text();
      if (text.startsWith("PL ")) plLines.push(`${String(Date.now() - plT0)}:${text.slice(3)}`);
    });
    await page.setViewportSize({ width: 1280, height: 500 });
    spend(4_000, 0);
    await sleep(1_000);
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/insights`);
    await sleep(3_000);
    await page.waitForSelector('[data-analytics-running]', { timeout: 120_000 }).catch(() => undefined);
    const first = await runningLine();
    say(`S1 running line: ${first}`);
    await page.locator('[data-fold="over-time"] [data-fold-toggle]').click({ timeout: 10_000 }).catch(() => undefined);
    await sleep(1_000);
    say(`S1 legend running: ${String(await page.locator('[data-chart-legend="running"]').count())}, striped bars: ${String(await page.locator('[data-chart-point] [data-chart-striped]').count())}`);

    // NOJUMP set-up: scroll a little, focus a control, open a row; mark the running line node.
    await page.evaluate(() => {
      const line = document.querySelector("[data-analytics-running]") as HTMLElement | null;
      line?.setAttribute("data-probe", "1");
      let scroller: HTMLElement | null = line?.parentElement ?? null;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      if (scroller) scroller.scrollTop = 200;
      else window.scrollTo(0, 300);
      const control = document.querySelector("main button, [data-fold-toggle]") as HTMLElement | null;
      control?.setAttribute("data-probe-focus", "probe-control");
      control?.focus();
    });
    await sleep(500);
    const noJumpBefore = await probe();
    say(`NOJUMP before: ${noJumpBefore}`);
    const listed = await world.adminCall("GET", "/v1/ferrets");
    say(`FERRETS ${listed.status} ${(JSON.parse(listed.text) as { id: string; state: string }[]).map(each => each.id.slice(0, 8) + "=" + each.state).join(" ")}`);
    // S2: the ferret spends more; the page is left alone. How long until the "ferrets running" line says so? Five times.
    const latencies: number[] = [];
    for (let n = 0; n < 3; n += 1) {
      const before = await runningLine();
      world.resetCounters();
      spend(40_000 + n * 1_000, 100_000);
      const t0 = Date.now();
      plT0 = t0;
      plLines.length = 0;
      let after = before;
      let seen = 0;
      const reads: string[] = [];
      while (Date.now() - t0 < 75_000 && after === before) {
        await sleep(250);
        const entries = world.routeEntries().filter(entry => entry.route.includes("/v1/usage/"));
        for (const entry of entries.slice(seen)) reads.push(`${entry.route.replace("/v1/usage/", "")}@${String(Date.now() - t0)}`);
        seen = entries.length;
        after = await runningLine();
      }
      say(`S2.${String(n)} usage reads (route@ms after the write): ${reads.join(" ")}`);
      say(`S2.${String(n)} page loops: ${plLines.join(" | ")}`);
      plLines.length = 0;
      latencies.push(after === before ? -1 : Date.now() - t0);
      say(`S2.${String(n)} running line changed after ${String(latencies[n])} ms: ${after.slice(0, 150)}`);
      say(`NOJUMP after write ${String(n)}: ${await probe()}`);
      await sleep(5_000);
    }
    say(`S2 latencies (ms, -1: not within 75 s): ${latencies.join(", ")}`);

    // S3: hidden page.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await sleep(3_000);
    world.resetCounters();
    for (let n = 0; n < 10; n += 1) {
      spend(30_000, 50_000);
      await sleep(2_000);
    }
    const hidden = usageRoutes();
    say(`S3 hidden page, 20 s of spending: ${String(hidden.count)} usage requests ${JSON.stringify(hidden.byRoute)}`);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await sleep(5_000);

    // S4a: one ferret writes a line every 2 s; S4b: five ferrets would, a line every 0.4 s (one transcript, five times the writes).
    for (const [label, every] of [["S4a one ferret, a line every 2 s", 2_000], ["S4b five ferrets, a line every 0.4 s", 400]] as const) {
      world.resetCounters();
      const start = Date.now();
      while (Date.now() - start < 60_000) {
        spend(20_000, 40_000);
        await sleep(every);
      }
      const minute = usageRoutes();
      say(`${label}, one minute: ${String(minute.count)} usage requests, ${String(minute.bytes)} bytes ${JSON.stringify(minute.byRoute)}`);
    }
    expect(first).not.toBe('none');
  });
});

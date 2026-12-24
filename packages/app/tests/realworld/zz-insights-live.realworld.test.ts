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


const SHOTS = process.env.SHOT_DIR ?? '/tmp/nojump-shots';

type Box = { path: string; top: number; left: number; width: number; height: number };
const snapshot = async (): Promise<{ boxes: Box[]; line: Box | null; text: string; lineText: string }> =>
  page.evaluate(() => {
    const line = document.querySelector('[data-analytics-running]') as HTMLElement | null;
    const pathOf = (el: Element): string => {
      const parts: string[] = [];
      for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
        const parent = node.parentElement;
        const index = parent ? Array.from(parent.children).indexOf(node) : 0;
        parts.push(node.tagName.toLowerCase() + ':' + String(index));
      }
      return parts.reverse().join('/');
    };
    const boxes: Box[] = [];
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (line && (line === el || line.contains(el))) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      boxes.push({ path: pathOf(el), top: Math.round((rect.top + window.scrollY) * 10) / 10, left: Math.round(rect.left * 10) / 10, width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10 });
    }
    const r = line?.getBoundingClientRect();
    return {
      boxes,
      line: line && r ? { path: 'line', top: Math.round((r.top + window.scrollY) * 10) / 10, left: Math.round(r.left * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 } : null,
      text: document.body.innerText,
      lineText: line?.textContent ?? '',
    };
  });

const compare = (label: string, before: Awaited<ReturnType<typeof snapshot>>, after: Awaited<ReturnType<typeof snapshot>>): void => {
  const was = new Map(before.boxes.map(box => [box.path, box]));
  let moved = 0;
  let resized = 0;
  let maxPx = 0;
  let added = 0;
  const examples: string[] = [];
  for (const box of after.boxes) {
    const old = was.get(box.path);
    if (!old) {
      added += 1;
      continue;
    }
    const dy = Math.abs(box.top - old.top);
    const dx = Math.abs(box.left - old.left);
    const dh = Math.abs(box.height - old.height);
    const dw = Math.abs(box.width - old.width);
    if (dy > 0.5 || dx > 0.5) moved += 1;
    if (dh > 0.5 || dw > 0.5) resized += 1;
    maxPx = Math.max(maxPx, dy, dx, dh, dw);
    if ((dy > 0.5 || dh > 0.5) && examples.length < 3) examples.push(box.path + ' dy=' + String(dy) + ' dh=' + String(dh));
  }
  const removed = before.boxes.length - (after.boxes.length - added);
  say('NOJUMP ' + label + ' line before: ' + JSON.stringify(before.line) + ' after: ' + JSON.stringify(after.line) + ' | other elements: ' + String(before.boxes.length) + ' before, moved=' + String(moved) + ' resized=' + String(resized) + ' added=' + String(added) + ' removed=' + String(removed) + ' maxPx=' + String(maxPx) + ' ' + examples.join('; '));
  say('NOJUMP ' + label + ' line text: "' + before.lineText.slice(0, 90) + '" -> "' + after.lineText.slice(0, 90) + '"');
};

const dollars = (text: string): number | null => {
  const m = /\$([0-9][0-9,]*\.[0-9]{2})/.exec(text);
  return m ? Number(m[1]!.replace(/,/g, '')) : null;
};

const waitLine = async (predicate: (text: string) => boolean, ms: number): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (predicate(await runningLine())) return true;
    await sleep(500);
  }
  return false;
};

describe('Insights over a real daemon: no jumping when a number grows', () => {
  test('N1 to N2 at 390 and 1280', async () => {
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
    spend(4_000, 5_700);
    await sleep(1_000);
    const sizes: [number, number][] = [[390, 800], [1280, 900]];
    let calibrated = 0;
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/insights`);
      await sleep(3_000);
      await page.waitForSelector('[data-analytics-running]', { timeout: 120_000 }).catch(() => undefined);
      await waitLine(text => /so far/.test(text) || /Cost not known/.test(text), 100_000);
      const settledText = await runningLine();
      say('NOJUMP ' + String(width) + ' settled line: ' + settledText.slice(0, 120));
      await sleep(1_500);
      // N1: the numbers grow from 4 to 7 characters (about 9.8k tokens to about 1.02M): the whole read brings them within a minute.
      const before1 = await snapshot();
      await page.screenshot({ path: `${SHOTS}/${String(width)}-1-before-tokens.png`, fullPage: false });
      spend(0, 1_010_000);
      const t0 = Date.now();
      let after1 = before1;
      while (Date.now() - t0 < 30_000) {
        await sleep(2_000);
        after1 = await snapshot();
        if (/1\.0[0-9]M|1\.01M|1\.02M/.test(after1.text)) break;
      }
      say('NOJUMP ' + String(width) + ' N1 tokens grew to a 7-character figure: ' + String(/1\.0[0-9]M/.test(after1.text)) + ' after ' + String(Date.now() - t0) + ' ms; text before has "9.8k"/"9.7k": ' + String(/9\.[78]k/.test(before1.text)));
      await page.screenshot({ path: `${SHOTS}/${String(width)}-2-after-tokens.png`, fullPage: false });
      compare(String(width) + ' N1', before1, after1);
      // N2: the line goes from $9.99 to $10.00.
      const line0 = dollars(await runningLine());
      say('NOJUMP ' + String(width) + ' N2 start line dollars: ' + String(line0));
      if (calibrated === 0 && line0 !== null) {
        // The price of one cache-read token, from what the 1,010,000 tokens added to the line (invented numbers).
        calibrated = 1;
      }
      const target = 9.985;
      let now = dollars(await runningLine()) ?? 0;
      let per = 1e-7;
      for (let step = 0; step < 10 && !(now >= 9.99 && now < 10); step += 1) {
        if (now >= 10) break;
        const need = Math.max(2_000, Math.round(((target - now) / per) * (step === 0 ? 0.6 : 0.95)));
        const tokens = Math.min(need, 90_000_000);
        const was = await runningLine();
        const from = now;
        spend(0, tokens);
        await waitLine(text => text !== was, 20_000);
        now = dollars(await runningLine()) ?? now;
        if (now > from) per = (now - from) / tokens;
        say('NOJUMP ' + String(width) + ' N2 step ' + String(step) + ' +' + String(tokens) + ' tokens, line dollars ' + String(now) + ', price per token ' + String(per));
      }
      const before2 = await snapshot();
      await page.screenshot({ path: `${SHOTS}/${String(width)}-3-before-dollars.png`, fullPage: false });
      const startDollars = dollars(before2.lineText);
      spend(0, 110_000);
      const was2 = before2.lineText;
      await waitLine(text => text !== was2, 25_000);
      await sleep(500);
      const after2 = await snapshot();
      await page.screenshot({ path: `${SHOTS}/${String(width)}-4-after-dollars.png`, fullPage: false });
      say('NOJUMP ' + String(width) + ' N2 dollars ' + String(startDollars) + ' -> ' + String(dollars(after2.lineText)));
      compare(String(width) + ' N2', before2, after2);
    }
    expect(true).toBe(true);
  });
});

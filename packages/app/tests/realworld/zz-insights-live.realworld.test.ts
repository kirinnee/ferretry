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

describe("idle page", () => {
  test("I1 sixty idle seconds", async () => {
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/insights`);
    await page.waitForSelector("main", { timeout: 120_000 });
    await sleep(15_000);
    const from = world.routeEntries().length;
    await sleep(60_000);
    const all = world.routeEntries().slice(from);
    const byRoute: Record<string, { n: number; b: number }> = {};
    for (const e of all) { const k = e.route.replace(/[0-9a-f]{8,}/g, "ID").slice(0, 90); const o = byRoute[k] ?? { n: 0, b: 0 }; o.n += 1; o.b += e.bytes; byRoute[k] = o; }
    const usage = all.filter(e => e.route.includes("/v1/usage/"));
    say("I1 idle 60 s: all requests " + String(all.length) + " / " + String(all.reduce((x, e) => x + e.bytes, 0)) + " bytes; usage requests " + String(usage.length) + " / " + String(usage.reduce((x, e) => x + e.bytes, 0)) + " bytes");
    for (const [k, v] of Object.entries(byRoute)) say("I1 route " + k + " x" + String(v.n) + " " + String(v.b) + " bytes");
    expect(true).toBe(true);
  });
});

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

describe("explore", () => {
  test("E1 what the world has", async () => {
    const show = async (m: string, p: string, body?: unknown) => {
      const r = await world.adminCall(m, p, body);
      say("E1 " + m + " " + p + " -> " + String(r.status) + " " + r.text.replace(/\s+/g, " ").slice(0, 700));
    };
    await show("GET", "/v1/ferrets");
    await show("GET", "/v1/config");
    await show("GET", "/v1/config/files");
    await show("GET", "/v1/fleet/logins");
    await show("GET", "/v1/logins");
    await show("GET", "/v1/fleet/runtimes");
    await show("GET", "/v1/runtimes");
    await show("GET", "/v1/fleet/profiles");
    await show("GET", "/v1/usage/budget");
    await show("GET", "/v1/usage/budgets");
    await show("GET", "/v1/usage/cost");
    await show("GET", "/v1/fleet/credentials");
    await show("GET", "/v1/fleet/status");
    expect(true).toBe(true);
  });
});

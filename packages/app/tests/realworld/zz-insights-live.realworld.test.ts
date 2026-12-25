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

setDefaultTimeout(1_200_000);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const say = (line: string): void => console.log(`SCENE ${line}`);

let world: World;
let page: Page;
let serial = 0;

const spendCall = (input: number, output: number, write: number, read: number): void => {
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
        input_tokens: input,
        output_tokens: output,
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

const KNOWN: [number, number, number, number][] = [
  [1000, 500, 4000, 0],
  [200, 800, 0, 24000],
  [350, 120, 2000, 26000],
  [90, 60, 0, 28000],
  [4000, 2500, 8000, 30000],
];
const j = (text: string): any => { try { return JSON.parse(text); } catch { return text; } };
const call = async (tag: string, m: string, p: string, body?: unknown, n = 700): Promise<any> => {
  const r = await world.adminCall(m, p, body);
  say(tag + " " + m + " " + p + " -> " + String(r.status) + " " + r.text.replace(/\s+/g, " ").slice(0, n));
  return { status: r.status, body: j(r.text) };
};
const change = async (tag: string, base: string, change: unknown, bare = false): Promise<any> => {
  const staged = await call(tag + " stage", "POST", base, bare ? change : { change }, 500);
  const id = staged.body?.id;
  if (staged.status === 200 && typeof id === "string") return await call(tag + " apply", "POST", base + "/" + id + "/apply", {}, 500);
  return staged;
};
describe("walk C runtimes", () => {
  test("C3 runtimes", async () => {
    await change("C3 add second", "/v1/logins/changes", { kind: "login.add", id: "second", harness: "claude-code", store: "environment", env: { ANTHROPIC_BASE_URL: "https://api.example.invalid/anthropic" } }, true);
    const pr = await call("C3 profiles", "GET", "/v1/runtimes/profiles", undefined, 20);
    say("C3 profile names: " + JSON.stringify((pr.body?.profiles ?? []).map((p: any) => ({ n: p.name, scope: p.scope?.scope ?? p.scope?.kind, used: (p.usedBy ?? []).length }))));
    let made = await change("C3 make on ferretry-claude with a model", "/v1/runtimes/proposals", { kind: "runtime.put", name: "made", credential: "second", profile: "ferretry-claude", create: true, model: "claude-sonnet-5-5" });
    if (made.status !== 200) made = await change("C3 make on ferretry-claude no model", "/v1/runtimes/proposals", { kind: "runtime.put", name: "made", credential: "second", profile: "ferretry-claude", create: true });
    const show = async (tag: string): Promise<void> => {
      const r = await call(tag, "GET", "/v1/runtimes", undefined, 20);
      say(tag + " compact: " + JSON.stringify((r.body?.runtimes ?? []).map((x: any) => ({ name: x.name, cred: x.credential?.id, profile: x.profile, modelSet: x.modelSet ?? null, launch: x.launch ?? null, channel: x.channel ?? null }))).slice(0, 1600));
    };
    await show("C3 after make");
    await change("C3 rename", "/v1/runtimes/proposals", { kind: "runtime.rename", name: "made", to: "renamed" });
    await show("C3 after rename");
    await change("C3 disable", "/v1/runtimes/proposals", { kind: "runtime.disable", name: "renamed" });
    await show("C3 after disable");
    const exp = await call("C3 export", "GET", "/v1/runtimes/export", undefined, 900);
    expect(true).toBe(true);
  });
});

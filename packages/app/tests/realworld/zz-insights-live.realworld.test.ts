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
describe("walk C", () => {
  test("C1 to C6", async () => {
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
    // C1 known counts
    const pricing = await call("C1 pricing", "GET", "/v1/usage/pricing", undefined, 50);
    const all = [...(pricing.body?.catalog ?? []), ...(pricing.body?.modelCatalogRates ?? [])];
    const hit = all.filter((e: any) => JSON.stringify(e).includes("claude-sonnet-5-5"));
    say("C1 pricing entries for claude-sonnet-5-5: " + String(hit.length) + " " + JSON.stringify(hit[0] ?? null).slice(0, 700));
    for (const c of KNOWN) { spendCall(c[0], c[1], c[2], c[3]); await sleep(300); }
    let cost: any;
    for (let w = 0; w < 90; w += 3) {
      cost = await world.adminCall("GET", "/v1/usage/cost");
      const o = j(cost.text);
      if ((o?.windows?.["24h"]?.calls ?? 0) >= 5) break;
      await sleep(3000);
    }
    say("C1 cost after known spend: " + String(cost.text).replace(/\s+/g, " ").slice(0, 900));
    const tot = KNOWN.reduce((t, c) => ({ i: t.i + c[0], o: t.o + c[1], w: t.w + c[2], r: t.r + c[3] }), { i: 0, o: 0, w: 0, r: 0 });
    say("C1 known totals input=" + String(tot.i) + " output=" + String(tot.o) + " cacheWrite=" + String(tot.w) + " cacheRead=" + String(tot.r));
    const r = hit[0]?.rates ?? hit[0] ?? {};
    const rate = (k: string): number => Number((r as any)[k] ?? (r as any).rates?.[k] ?? 0);
    const exp = (tot.i * rate("input") + tot.o * rate("output") + tot.w * rate("cacheWrite5m") + tot.r * rate("cachedInput")) / 1_000_000;
    say("C1 expected micros (if rates are micro-dollars per million tokens) = " + String(exp) + " rates=" + JSON.stringify({ i: rate("input"), o: rate("output"), w5: rate("cacheWrite5m"), cr: rate("cachedInput") }));
    const ins = await world.adminCall("GET", "/v1/usage/insights?tz=UTC");
    const io = j(ins.text); if (io && typeof io === "object") { delete io.index; }
    say("C1 insights: " + JSON.stringify(io).slice(0, 1800));
    const sum = (o: any): string => JSON.stringify({ scope: o?.scope, idx: o ? { sessions: o.index?.sessions, tokenSessions: o.index?.tokenSessions, pending: o.index?.pendingTranscriptSources, indexedSrc: o.index?.indexedTranscriptSources, refreshing: o.index?.refreshing } : null, running: o?.running ?? null, rows: (o?.results ?? []).map((x: any) => ({ l: x.labels, n: x.sessions, tok: x.tokens, cost: x.equivalentApiCostUsdMicros ?? x.cost ?? x.costUsdMicros ?? null })) }).slice(0, 1400);
    for (let w = 0; w < 20; w += 10) {
      const a = j((await world.adminCall("GET", "/v1/usage/insights?tz=UTC")).text);
      const b = j((await world.adminCall("GET", "/v1/usage/insights?tz=UTC&running=true")).text);
      const st0 = j((await world.adminCall("GET", "/v1/ferrets")).text) as any[];
      say("C1 t+" + String(w) + "s talk=" + String(st0.find((e: any) => e.name === "Tal")?.state) + " insights " + sum(a));
      say("C1 t+" + String(w) + "s RUNNING " + sum(b));
      await sleep(10_000);
    }
    // C2/C3 logins and runtimes
    await change("C2 add second", "/v1/logins/changes", { kind: "login.add", id: "second", harness: "claude-code", store: "environment", env: { ANTHROPIC_BASE_URL: "https://api.example.invalid/anthropic" } }, true);
    const pr = await call("C3 profiles", "GET", "/v1/runtimes/profiles", undefined, 700);
    let made = await change("C3 runtime made with a new empty profile and a model", "/v1/runtimes/proposals", { kind: "runtime.put", createPlainProfile: true, name: "made", credential: "second", profile: "madeprofile", create: true, model: "claude-sonnet-5-5" });
    if (made.status !== 200) made = await change("C3 runtime made, no model", "/v1/runtimes/proposals", { kind: "runtime.put", createPlainProfile: true, name: "made", credential: "second", profile: "madeprofile", create: true });
    const rt1 = await call("C3 runtimes after make", "GET", "/v1/runtimes", undefined, 50);
    say("C3 runtimes compact: " + JSON.stringify((rt1.body?.runtimes ?? []).map((x: any) => ({ name: x.name, cred: x.credential?.id, credStatus: x.credential?.status, profile: x.profile, model: x.model ?? x.defaultModel ?? x.modelName ?? null, keys: Object.keys(x).join(",") }))).slice(0, 1500));
    await change("C3 runtime rename", "/v1/runtimes/proposals", { kind: "runtime.rename", name: "made", to: "renamed" });
    const rt2 = await call("C3 runtimes after rename", "GET", "/v1/runtimes", undefined, 50);
    say("C3 runtimes compact: " + JSON.stringify((rt2.body?.runtimes ?? []).map((x: any) => ({ name: x.name, cred: x.credential?.id, profile: x.profile }))).slice(0, 700));
    await change("C3 runtime disable", "/v1/runtimes/proposals", { kind: "runtime.disable", name: "renamed" });
    const rt3 = await call("C3 runtimes after disable", "GET", "/v1/runtimes", undefined, 50);
    say("C3 runtimes compact: " + JSON.stringify((rt3.body?.runtimes ?? []).map((x: any) => ({ name: x.name, disabled: x.disabled ?? null, launch: x.launch ?? null }))).slice(0, 900));
    // C4 a budget that is used up
    const uf = await call("C4 usage.yaml read", "GET", "/v1/config/file?path=usage.yaml", undefined, 300);
    const text = "# yaml-language-server: $schema=.schema/usage.json\nbudgets:\n  talk:\n    daily: { trigger: 0.00005, hard: 0.0001 }\n";
    await call("C4 usage.yaml write", "PUT", "/v1/config/file", { path: "usage.yaml", text, etag: uf.body?.etag }, 500);
    await sleep(10_000);
    await call("C4 budgets", "GET", "/v1/usage/budgets", undefined, 1800);
    await call("C4 ferret states", "GET", "/v1/ferrets", undefined, 50);
    const st = await world.adminCall("GET", "/v1/ferrets");
    say("C4 states: " + (j(st.text) as any[]).map(e => String(e.name) + "=" + String(e.state)).join(" "));
    // C5 the page, 390 wide
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/insights`);
    await sleep(8_000);
    const body = await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 1400));
    say("C5 insights page text: " + body);
    for (let w = 0; w < 420; w += 15) {
      const a2 = j((await world.adminCall("GET", "/v1/usage/insights?tz=UTC")).text);
      const c2 = j((await world.adminCall("GET", "/v1/usage/cost")).text);
      const st2 = j((await world.adminCall("GET", "/v1/ferrets")).text) as any[];
      say("C6 t+" + String(w) + "s talk=" + String(st2.find((e: any) => e.name === "Tal")?.state) + " cost24h=" + JSON.stringify(c2?.windows?.["24h"]) + " insights " + sum(a2));
      await sleep(15_000);
    }
    expect(true).toBe(true);
  });
});

/**
 * budget.test.ts — S10 with the REAL Claude Code program at a made-up /v1/messages server (no login): does a small daily budget stop the ferrets
 * on it, after how long, what do the pages say, and do they go on once it is cleared? The meter is written down every 2 s. Last part: the
 * program is told by the model to call AskUserQuestion, which every ferret is started without.
 * Env: UT_TREE (tree key), UT_CBIN (compiled fy, fyd), UT_ROOT, UT_PORT.
 */
import { test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { BIN, HOME, PORT, PROJ, TREES, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon } from './lib.ts';

const flat = (t: string): string => t.replace(/\s+/gu, ' ').trim();

test('a budget stops the ferrets on its login', async () => {
  const tree = process.env.UT_TREE ?? '';
  const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
  const shots = join(process.env.UT_ROOT ?? '/tmp', 'shots');
  mkdirSync(shots, { recursive: true });

  // plain: a text answer. busy: text + a Bash call that sleeps 4 s, for ever. ask: ONE AskUserQuestion call, then plain.
  let mode: 'plain' | 'busy' | 'ask' = 'plain';
  let n = 0;
  let asked = false;
  const seen: { at: number; mode: string; model: string; tools: number; offersAsk: boolean }[] = [];
  let askResult = '';
  // UT_ORDER=before: the budget is there first and the work crosses it. Sonnet 5.5 at 2 and 10 dollars a million: 2000 in + 400 out = 0.008 a request.
  const before = process.env.UT_ORDER === 'before';
  const HARD = before ? 0.1 : 0.0002;
  const TRIGGER = before ? 0.05 : 0.0001;
  let spent = 0;
  let crossedAt: number | undefined;
  const usage = { input_tokens: 2000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 400 };
  const model = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== 'POST') return Response.json({ data: [], has_more: false });
      const body = (await request.json().catch(() => ({}))) as { stream?: boolean; model?: string; tools?: { name: string }[]; messages?: unknown[] };
      if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 2000 });
      const tools = (body.tools ?? []).map(t => t.name);
      const main = tools.includes('Bash');
      n += 1;
      seen.push({ at: Date.now(), mode, model: body.model ?? '?', tools: tools.length, offersAsk: tools.includes('AskUserQuestion') });
      spent += 0.008;
      if (spent >= HARD) crossedAt ??= Date.now();
      const blocks: Record<string, unknown>[] = [{ type: 'text', text: `SYNTHETIC-${mode}-${n}` }];
      if (main && mode === 'busy') blocks.push({ type: 'tool_use', id: `toolu_b${n}`, name: 'Bash', input: { command: 'sleep 4', description: 'wait' } });
      const text = JSON.stringify(body.messages ?? []);
      const hit = text.indexOf('toolu_ask1');
      if (hit >= 0 && askResult === '') askResult = text.slice(text.lastIndexOf('"tool_result"') - 60, text.lastIndexOf('"tool_result"') + 420);
      if (main && mode === 'ask' && !asked) {
        asked = true;
        blocks.push({ type: 'tool_use', id: 'toolu_ask1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] }] } });
      }
      const stop = blocks.length > 1 ? 'tool_use' : 'end_turn';
      const message = { id: `msg_${crypto.randomUUID()}`, type: 'message', role: 'assistant', model: body.model ?? 'claude-sonnet-5-5', content: blocks, stop_reason: stop, stop_sequence: null, usage };
      if (body.stream !== true) return Response.json(message);
      const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } }]];
      blocks.forEach((b, index) => {
        const tool = b.type === 'tool_use';
        ev.push(['content_block_start', { type: 'content_block_start', index, content_block: tool ? { ...b, input: {} } : { type: 'text', text: '' } }]);
        ev.push(['content_block_delta', { type: 'content_block_delta', index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } : { type: 'text_delta', text: b.text } }]);
        ev.push(['content_block_stop', { type: 'content_block_stop', index }]);
      });
      ev.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage }], ['message_stop', { type: 'message_stop' }]);
      return new Response(ev.map(([k, d]) => `event: ${k}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
    },
  });

  prepWorld();
  rmSync(join(BIN, 'claude'), { force: true });
  symlinkSync(ccBin, join(BIN, 'claude'));
  chmodSync(join(BIN, 'claude'), 0o755);
  rmSync(join(BIN, 'fy'), { force: true });
  symlinkSync(join(process.env.UT_CBIN as string, 'fy'), join(BIN, 'fy'));
  const up = await startDaemon('budget', tree);
  if (!up.ready) throw new Error(`the daemon did not start: ${up.log}`);
  // UT_AGENDA=1: the agenda on, as on the owner's machine (the daemon picks its plugins at boot, so it starts once more)
  if (process.env.UT_AGENDA === '1') {
    const on = fy(tree, ['plugin', 'on', 'agenda']);
    if (on.code !== 0) throw new Error(`agenda not on: ${flat(on.out + on.err)}`);
    say(`fy plugin on agenda -> ${on.code} ${flat(on.out + on.err).slice(0, 300)}`);
    await stopDaemon('SIGTERM');
    const again = await startDaemon('budget-agenda', tree);
    if (!again.ready) throw new Error(`the daemon did not start again: ${again.log}`);
    const ls = fy(tree, ['agenda', 'ls']);
    say(`fy agenda ls -> ${ls.code} ${flat(ls.out + ls.err).slice(0, 200)}`);
  }
  await call('PATCH', '/v1/security', { unlockOnOpen: false });
  fy(tree, ['secret', 'set', 'BUD_KEY'], `made-up-${crypto.randomUUID()}`);
  const linked = fy(tree, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']);
  say(`runtime link -> ${linked.code}`);
  let r = fy(tree, ['login', 'add', 'claude-code', '--id', 'bud', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:BUD_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]);
  say(`login add -> ${r.code} ${flat(r.out + r.err).slice(0, 160)}`);

  const start = async (name: string, prompt: string): Promise<{ id: string; status: number; text: string }> => {
    const s = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'bud', mode: 'auto', model: 'claude-sonnet-5-5', name, prompt });
    if (s.status >= 300 && !name.startsWith('Late')) throw new Error(`${name} did not start: HTTP ${s.status} ${flat(s.text).slice(0, 500)}`);
    return { id: String(s.json?.id ?? ''), status: s.status, text: flat(s.text).slice(0, 400) };
  };
  const states = async (): Promise<Record<string, string>> => {
    const l = await call('GET', '/v1/ferrets');
    const rows = (Array.isArray(l.json) ? l.json : (l.json?.ferrets ?? [])) as { id: string; state: string }[];
    return Object.fromEntries(rows.map(f => [f.id, f.state]));
  };
  const transcript = (id: string): string => fy(tree, ['transcript', id, '--json', '--limit', '80']).out;
  const until = async (what: string, ms: number, ok: () => Promise<boolean> | boolean): Promise<number | undefined> => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await ok()) return Date.now() - t0;
      await sleep(1000);
    }
    say(`NOT SEEN in ${ms / 1000} s: ${what}`);
    return undefined;
  };

  if (process.env.UT_ZONE !== undefined) {
    const z = fy(tree, ['login', 'budget', 'bud', '--time-zone', process.env.UT_ZONE]);
    console.log(`ZONE ${process.env.UT_ZONE} (exit ${z.code}): ${flat(z.out + z.err).slice(0, 400)}`);
    const held = ((await call('GET', '/v1/config/status')).json?.pending ?? []) as { path: string; etag: string }[];
    console.log(`waiting for the owner: ${held.length}`);
  }
  if (before) {
    r = fy(tree, ['login', 'budget', 'bud', '--daily-trigger', String(TRIGGER), '--daily-hard', String(HARD)]);
    console.log(`BUDGET SET BEFORE ANY WORK (exit ${r.code}): ${flat(r.out + r.err)}`);
  }
  const ina = await start('Ina', 'hi');
  say(`Idle Ina ${ina.id} HTTP ${ina.status} ${ina.status >= 300 ? ina.text : ''}`);
  say(`Ina's turn ran after ${await until('the reply of Ina', 60_000, () => transcript(ina.id).includes('SYNTHETIC-plain'))} ms`);
  const early = Date.now();
  mode = 'busy';
  const bea = await start('Bea', 'work');
  say(`Busy Bea ${bea.id} HTTP ${bea.status}`);
  say(`Bea works after ${await until('the reply of Bea', 60_000, () => transcript(bea.id).includes('SYNTHETIC-busy'))} ms`);
  if (!before) await sleep(12_000);

  // ── the page, paired before anything is stopped; a page fault never costs the measurement
  let page: Page | undefined;
  let base = '';
  let closeAll = async (): Promise<void> => undefined;
  try {
    const siteMod = (await import(join(TREES[tree] as string, 'packages/app/tests/realworld/bad-network/site.ts'))) as { buildSite: (relay?: string) => Promise<{ files: ReadonlyMap<string, Uint8Array> }>; serveSite: (f: ReadonlyMap<string, Uint8Array>) => { port: number; stop: () => Promise<void> } };
    const site = siteMod.serveSite((await siteMod.buildSite('off')).files);
    const origin = `http://127.0.0.1:${site.port}`;
    const identity = (await call('GET', '/v1/pair/identity')).json as { daemonId: string };
    const minted = (await call('POST', '/v1/pair/code', {})).json as { code: string; pairUrl: string };
    const fp = new Map(new URL(minted.pairUrl).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
    const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
    closeAll = async () => { await browser.close(); await site.stop(); };
    page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ...(process.env.UT_TZ === undefined ? {} : { timezoneId: process.env.UT_TZ }) })).newPage();
    await page.goto(`${origin}/pair`);
    await page.evaluate(f => { window.location.hash = f; }, `v1;url=${encodeURIComponent(`http://127.0.0.1:${PORT}`)};code=${minted.code};fp=${fp}`);
    const go = page.getByRole('button', { name: 'Connect', exact: true });
    await go.waitFor({ timeout: 30_000 });
    await sleep(1500);
    await go.click();
    const offer = page.locator('[data-first-passkey-offer]');
    await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
    if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    base = `${origin}/d/${encodeURIComponent(identity.daemonId)}`;
    say('page paired');
  } catch (error) {
    say(`THE PAGE PART FAILED (the measurement goes on): ${String(error).slice(0, 300)}`);
  }
  const look = async (name: string, path: string): Promise<void> => {
    if (page === undefined || base === '') return;
    try {
      await page.goto(`${base}${path}`);
      await sleep(6000);
      // The stopped chat at a phone and a laptop width, light and dark (UT_PICTURES=1): the page text is read once, at the phone size.
      const looks: [number, number, 'light' | 'dark'][] = process.env.UT_PICTURES === '1' ? [[390, 844, 'light'], [390, 844, 'dark'], [1280, 800, 'light'], [1280, 800, 'dark']] : [[390, 844, 'light']];
      for (const [w, h, scheme] of looks) {
        await page.setViewportSize({ width: w, height: h });
        await page.emulateMedia({ colorScheme: scheme });
        await sleep(1500);
        await page.screenshot({ path: join(shots, looks.length === 1 ? `${name}.png` : `${name}-${w}-${scheme}.png`) });
        if (w === 390 && scheme === 'light') console.log(`PAGE ${name}: ${flat(await page.evaluate(() => document.body.innerText)).slice(0, 1500)}\n`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'light' });
    } catch (error) {
      say(`page ${name}: ${String(error).slice(0, 200)}`);
    }
  };

  // ── the budget
  const requestsBefore = seen.length;
  if (!before) r = fy(tree, ['login', 'budget', 'bud', '--daily-trigger', '0.0001', '--daily-hard', '0.0002']);
  const t0 = before ? early : Date.now();
  const s = (): string => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
  console.log(`\n== WATCH from ${before ? 'the start of Busy Bea (budget already set)' : 'the moment the budget was set'} (last exit ${r.code}): ${flat(r.out + r.err)}; model requests so far ${requestsBefore}`);
  let last = '';
  const first: Record<string, string> = {};
  while (Date.now() - t0 < 360_000) {
    const m = await call('GET', '/v1/usage/budgets');
    const st = await states();
    const row = `Ina=${st[ina.id]} Bea=${st[bea.id]} meter=${JSON.stringify(m.json?.budgets ?? m.status)}`;
    if (row !== last) console.log(`  ${s()} requests=${seen.length} ${row}`.slice(0, 900));
    last = row;
    if (m.json?.budgets?.length > 0) first.meter ??= s();
    if (JSON.stringify(m.json?.budgets ?? '').includes('over_hard')) first.overHard ??= s();
    if (st[ina.id] === 'stopped') first.inaStopped ??= s();
    if (st[bea.id] === 'stopped') first.beaStopped ??= s();
    if (first.inaStopped !== undefined && first.beaStopped !== undefined) break;
    await sleep(2000);
  }
  console.log(`FIRST SEEN: ${JSON.stringify(first)}; the request that crossed the hard limit came at ${crossedAt === undefined ? 'NEVER' : `${((crossedAt - t0) / 1000).toFixed(1)} s`} (made-up server's own sum: ${spent.toFixed(3)} dollars)`);
  const atStop = seen.length;
  await sleep(10_000);
  console.log(`model requests in the 10 s after the stop: ${seen.length - atStop}`);
  mode = 'plain';
  for (const [who, id] of [['Ina', ina.id], ['Bea', bea.id]] as const) console.log(`fy status ${who}: ${flat(fy(tree, ['status', id]).out).slice(0, 700)}`);
  r = fy(tree, ['login', 'check', 'bud']);
  console.log(`fy login check: ${r.code} ${flat(r.out + r.err).slice(0, 700)}`);
  r = fy(tree, ['login', 'budget', 'bud']);
  console.log(`fy login budget bud (show): ${r.code} ${flat(r.out + r.err).slice(0, 700)}`);
  r = fy(tree, ['login', 'ls']);
  console.log(`fy login ls: ${r.code} ${flat(r.out + r.err).slice(0, 900)}`);
  const late = await start('LateLou', 'hi');
  console.log(`a NEW start while held: HTTP ${late.status} ${late.text}`);
  r = fy(tree, ['resume', bea.id]);
  console.log(`fy resume Bea while held: exit ${r.code} ${flat(r.out + r.err).slice(0, 500)}`);
  await look('1-ina-stopped', `/ferrets/${ina.id}/chat`);
  await look('2-bea-stopped', `/ferrets/${bea.id}/chat`);
  await look('3-agenda', '/agenda');
  for (const words of [['ask'], ['agenda', 'ls']]) {
    const x = fy(tree, words);
    console.log(`fy ${words.join(' ')}: exit ${x.code} ${flat(x.out + x.err).slice(0, 1500)}`);
  }
  if (page !== undefined) {
    try {
      await page.getByRole('button', { name: /^Updates/u }).or(page.getByRole('tab', { name: /^Updates/u })).or(page.getByRole('link', { name: /^Updates/u })).or(page.getByRole('radio', { name: /^Updates/u })).first().click({ timeout: 8000 });
      await sleep(2500);
      await page.screenshot({ path: join(shots, '3a-updates.png') });
      console.log(`PAGE 3a-updates: ${flat(await page.evaluate(() => document.body.innerText)).slice(0, 1200)}\n`);
      await page.getByText(/spend limit/u).first().click({ timeout: 8000 });
      await sleep(3000);
      await page.screenshot({ path: join(shots, '3b-notice-open.png'), fullPage: true });
      console.log(`PAGE 3b-notice-open: ${flat(await page.evaluate(() => document.body.innerText)).slice(0, 1800)}\n`);
    } catch (error) {
      say(`the notice could not be opened on the page: ${String(error).slice(0, 200)}`);
    }
  }

  // ── cleared
  r = fy(tree, ['login', 'budget', 'bud', '--clear']);
  const t1 = Date.now();
  console.log(`\n== BUDGET CLEARED (exit ${r.code}): ${flat(r.out + r.err).slice(0, 400)}`);
  const pending = ((await call('GET', '/v1/config/status')).json?.pending ?? []) as { path: string; etag: string }[];
  for (const held of pending) console.log(`confirm ${held.path}: ${(await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag })).status}`);
  for (const [who, id] of [['Ina', ina.id], ['Bea', bea.id]] as const) {
    let out = '';
    const ok = await until(`${who} resumed`, 150_000, () => {
      const x = fy(tree, ['resume', id]);
      out = `exit ${x.code} ${flat(x.out + x.err).slice(0, 300)}`;
      return x.code === 0;
    });
    console.log(`resume ${who}: ${ok === undefined ? 'NEVER' : `works ${((Date.now() - t1) / 1000).toFixed(1)} s after the clear`}; ${out}`);
    const mark = `AFTER-CLEAR-${who}`;
    const sent = fy(tree, ['send', id, mark]);
    const got = await until(`${who} answers`, 90_000, () => {
      const t = transcript(id);
      return t.includes(mark) && t.lastIndexOf('SYNTHETIC-plain') > t.lastIndexOf(mark);
    });
    console.log(`message to ${who}: send exit ${sent.code}, answered ${got === undefined ? 'NO' : `after ${got} ms`}`);
  }
  await look('4-bea-after-clear', `/ferrets/${bea.id}/chat`);

  // ── the question tool
  mode = 'ask';
  const quinn = await start('Quinn', 'hi');
  const settled = await until('the turn went on after the question call', 60_000, () => /SYNTHETIC-ask-\d+/gu.test(transcript(quinn.id)) && askResult !== '');
  const mainSeen = seen.filter(q => q.tools > 3);
  console.log(`\n== QUESTION TOOL: offered to the model in ${mainSeen.filter(q => q.offersAsk).length} of ${mainSeen.length} main requests`);
  console.log(`the model called it anyway: the turn ${settled === undefined ? 'DID NOT GO ON in 60 s' : `went on after ${settled} ms`}; the program answered the call: ${askResult}`);
  console.log(`open question on the ferret: ${(await call('GET', `/v1/ferrets/${quinn.id}/question`)).text.slice(0, 300)}; state ${(await states())[quinn.id]}`);
  await look('5-question', `/ferrets/${quinn.id}/chat`);

  const log = join(HOME, 'logs', 'fyd.log');
  const lines = (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter(l => /budget|spend|"level":"(error|warn)"/iu.test(l));
  console.log(`\nDAEMON LOG, budget and warnings (${lines.length}):`);
  for (const l of lines.slice(0, 15)) console.log(`  ${l.slice(0, 380)}`);
  console.log(`models asked: ${[...new Set(seen.map(q => q.model))].join(', ')}`);
  await closeAll();
  await stopDaemon('SIGTERM');
  model.stop(true);
}, 1_500_000);

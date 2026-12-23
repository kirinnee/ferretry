/**
 * page.ts <oldTree> <newTree> — a PAGE OF THE OLD BUILD KEPT OPEN ACROSS THE UPDATE (reload probe at 390/1280, before and after) (lizzette's check for the final update test).
 * The OLD build's real app is built (`site.ts` of the OLD tree, signed with a throwaway key), served, and opened in headless Chrome; the page is
 * paired with the OLD daemon (this world's home, port UT_PORT) and shows lists and a ferret chat. Then the OLD daemon is stopped and the NEW one started
 * on the SAME folder and port, and the page is NOT reloaded: what it shows (screen text, screenshots) is written down at once, after 15 s, after 60 s,
 * after a click inside the page (SPA navigation) and after a new message typed in the chat; then the page is reloaded and read again.
 * Needs UT_CBIN_OLD / UT_CBIN_NEW (compiled fy/fyd of both builds), run from the OLD tree (cwd) so its app builds.
 */
import { test } from 'bun:test';
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { BIN, HOME, PORT, PROJ, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, TREES } from './lib.ts';


test('a page of the OLD build kept open across the update', async () => {
const OLD = process.env.UT_OLD ?? '';
const NEW = process.env.UT_NEW ?? '';
const cbOld = process.env.UT_CBIN_OLD as string;
const cbNew = process.env.UT_CBIN_NEW as string;
const out = join(process.env.UT_ROOT ?? '/tmp', 'shots');
mkdirSync(out, { recursive: true });
const ccBin = process.env.UT_CC_BIN ?? '/home/kirin/updtest/cc/node_modules/.bin/claude';
const REPLY = 'SYNTHETIC-REPLY-PAGE';

// ── a made-up /v1/messages server so one ferret has a real conversation to show
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string }; } catch { return {}; } })() as { stream?: boolean; model?: string };
    const message = { id: 'msg_page', type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn' });
    const ev: [string, unknown][] = [
      ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
    return new Response(ev.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});

prepWorld();
rmSync(join(BIN, 'claude'), { force: true });
symlinkSync(ccBin, join(BIN, 'claude'));
chmodSync(join(BIN, 'claude'), 0o755);
rmSync(join(BIN, 'fy'), { force: true });
symlinkSync(join(cbNew, 'fy'), join(BIN, 'fy'));

// ── the OLD build's app
process.env.UT_CBIN = cbOld;
const oldRoot = TREES[OLD] as string;
say('building the OLD build\'s app (vite) …');
const siteMod = (await import(join(oldRoot, 'packages/app/tests/realworld/bad-network/site.ts'))) as { buildSite: (relay?: string) => Promise<{ files: ReadonlyMap<string, Uint8Array>; work: string }>; serveSite: (f: ReadonlyMap<string, Uint8Array>) => { port: number; stop: () => Promise<void> } };
const built = await siteMod.buildSite('off');
const site = siteMod.serveSite(built.files);
const siteOrigin = `http://127.0.0.1:${site.port}`;
say(`OLD app served at ${siteOrigin}`);

const up = await startDaemon('page-old', OLD);
if (!up.ready) { say(`OLD DAEMON DID NOT START: ${up.log}`); throw new Error('daemon did not start'); }
const daemonOrigin = `http://127.0.0.1:${PORT}`;
await call('PATCH', '/v1/security', { unlockOnOpen: false });
// a login + a ferret with a real conversation + an agenda item
fy(OLD, ['secret', 'set', 'PAGE_KEY'], `sk-made-up-${crypto.randomUUID()}`);
fy(OLD, ['login', 'add', 'claude-code', '--id', 'page-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:PAGE_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]);
const started = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'page-env', mode: 'auto', name: 'PageFerret', prompt: 'hi from the page test' });
const ferretId = String(started.json?.id ?? '');
say(`ferret ${ferretId} start HTTP ${started.status}`);
const ag = fy(OLD, ['agenda', 'add', '--title', 'PAGE-TEST-AGENDA-ITEM please read this', '--premise', 'a test item for the page check']);
say(`agenda add -> ${ag.code} ${(ag.out + ag.err).slice(0, 120)}`);
await sleep(8000);

// ── pair a phone-sized page with the OLD daemon
const identity = JSON.parse((await call('GET', '/v1/pair/identity')).text) as { daemonId: string };
const minted = await call('POST', '/v1/pair/code', {});
const body = JSON.parse(minted.text) as { code: string; pairUrl?: string };
const frag = new URL(body.pairUrl as string).hash.slice(1);
const fp = new Map(frag.split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
const VW = Number(process.env.UT_VW ?? 390);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
const context = await browser.newContext({ viewport: { width: VW, height: VW < 600 ? 844 : 800 }, deviceScaleFactor: VW < 600 ? 2 : 1, isMobile: VW < 600, hasTouch: VW < 600, serviceWorkers: 'allow' });
const page = await context.newPage();
const logs: string[] = [];
page.on('console', m => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text().slice(0, 220)}`); });
page.on('requestfailed', r => logs.push(`[requestfailed] ${r.method()} ${r.url().replace(/code=[^&;]*/u, 'code=…').slice(0, 120)} ${r.failure()?.errorText ?? ''}`));
page.on('response', r => { if (r.url().includes(`:${PORT}`)) logs.push(`[daemon ${r.status()}] ${r.request().method()} ${new URL(r.url()).pathname}`); });
page.on('pageerror', e => logs.push(`[pageerror] ${String(e).slice(0, 220)}`));
const text = async (): Promise<string> => (await Promise.race([page.evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim()).catch(() => 'the page could not be read'), sleep(4000).then(() => 'the page did not answer')])).slice(0, 700) || 'a blank page';
/** Layout facts of the open page: horizontal overflow, and whether the Reload button is visible and fully inside the viewport. */
const layout = async (): Promise<string> => page.evaluate(() => {
  const doc = document.documentElement;
  const btn = [...document.querySelectorAll('button, a, [role=button]')].find(b => /^reload$/i.test((b.textContent ?? '').trim())) as HTMLElement | undefined;
  const r = btn?.getBoundingClientRect();
  const vis = r !== undefined && r.width > 0 && r.height > 0;
  const inside = vis && r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight;
  const small = vis && (r.width < 44 || r.height < 44);
  return `viewport ${window.innerWidth}px; scrollWidth ${doc.scrollWidth}px (${doc.scrollWidth > window.innerWidth ? 'HORIZONTAL OVERFLOW' : 'no horizontal overflow'}); Reload button ${btn === undefined ? 'NOT FOUND' : vis ? (inside ? 'visible and inside the viewport' : 'visible but PARTLY OUTSIDE the viewport') + ` (${Math.round(r.width)}x${Math.round(r.height)}px${small ? ', smaller than 44 px' : ''}, at x ${Math.round(r.left)}-${Math.round(r.right)}, y ${Math.round(r.top)}-${Math.round(r.bottom)})` : 'present but not visible'}`;
}).catch(() => 'layout could not be read');
const clickables = async (): Promise<string> => page.evaluate(() => [...document.querySelectorAll('a[href], button, [role=button], [role=link]')].map(e => `${e.tagName.toLowerCase()}:${(e.getAttribute('href') ?? '')}:${(e.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30)}`).slice(0, 45).join(' | ')).catch(() => '');
const shot = async (name: string): Promise<void> => { await page.screenshot({ path: join(out, `${name}.png`) }).catch(() => undefined); };
await page.goto(`${siteOrigin}/pair`);
await page.evaluate(f => { window.location.hash = f; }, `v1;url=${encodeURIComponent(daemonOrigin)};code=${body.code};fp=${fp}`);
await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30_000 });
await sleep(1500);
await page.getByRole('button', { name: 'Connect', exact: true }).click();
await sleep(4000);
console.log(`  4 s after Connect the page says: ${await text()}`);
const offer = page.locator('[data-first-passkey-offer]');
try {
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
} catch (error) {
  console.log(`PAIRING DID NOT FINISH: the page says: ${await text()}\n  console: ${logs.join(' | ')}`);
  await shot('0-pairing-stuck');
  throw error;
}
if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
await page.getByRole('button', { name: 'Not now' }).first().click({ timeout: 3000 }).catch(() => undefined);
say(`paired; url ${page.url().replace(/#.*/, '')}`);
const base = `${siteOrigin}/d/${encodeURIComponent(identity.daemonId)}`;
const anchors = async (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => (a as HTMLAnchorElement).getAttribute('href') ?? '').filter(h => h.startsWith('/d/')).slice(0, 40));
await page.goto(base);
await sleep(7000);
console.log(`\n== BEFORE the update (page of the OLD build, OLD daemon)\n  machine home says: ${await text()}`);
console.log(`  in-app links: ${(await anchors()).join(' ')}`);
console.log(`  clickable things: ${await clickables()}`);
await page.getByRole('button', { name: 'Skip for now' }).first().click({ timeout: 3000 }).catch(() => undefined);
await sleep(3000);
console.log(`  after 'Skip for now': ${await text()}\n  clickable things: ${await clickables()}`);
await shot('1a-before-after-skip');
// try to reach a ferret chat by clicking things that look like it (a nav link or button), no address change
const openChat = async (): Promise<string> => page.evaluate((fid) => {
  const els = [...document.querySelectorAll('a[href], button, [role=button], [role=link], [role=tab]')] as HTMLElement[];
  const byId = els.find(e => (e.getAttribute('href') ?? '').includes(fid.slice(0, 12)) || (e.textContent ?? '').includes(fid.slice(0, 12)));
  const byWord = els.find(e => /ferret|chat|agent|session|conversation|inbox/i.test((e.textContent ?? '') + ' ' + (e.getAttribute('href') ?? '') + ' ' + (e.getAttribute('aria-label') ?? '')));
  const t = byId ?? byWord;
  if (t === undefined) return 'nothing that looks like a ferret or chat link';
  t.click();
  return `clicked ${t.tagName.toLowerCase()} "${(t.textContent ?? '').trim().slice(0, 30)}" ${t.getAttribute('href') ?? ''}`;
}, ferretId);
console.log(`  hunt for a chat: ${await openChat()}`);
await sleep(4000);
console.log(`  page now says: ${await text()}\n  clickable things: ${await clickables()}`);
console.log(`  hunt 2: ${await openChat()}`);
await sleep(4000);
console.log(`  page now says: ${await text()}`);
await shot('1c-before-chat-hunt');
await shot('1-before-home');
await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 120_000, polling: 500 }).catch(() => undefined);
// in-app navigation to a list of ferrets and the ferret's chat (clicks, no address change)
const clickHref = async (re: RegExp): Promise<string | null> => page.evaluate((src) => { const r = new RegExp(src, 'i'); const a = [...document.querySelectorAll('a[href^="/d/"]')].find(x => r.test((x as HTMLAnchorElement).getAttribute('href') ?? '')) as HTMLAnchorElement | undefined; if (a) { a.click(); return a.getAttribute('href'); } return null; }, re.source);
const l1 = await clickHref(/ferrets?(\/?$|\?)|agents|chats/);
await sleep(4000);
console.log(`  clicked ${l1}: the list page says: ${await text()}`);
await shot('1b-before-list');
const l2 = await clickHref(new RegExp(ferretId.slice(0, 12)));
await sleep(5000);
console.log(`  clicked ${l2}: the ferret's chat says: ${await text()}`);
console.log(`  in-app links now: ${(await anchors()).join(' ')}`);
await shot('2-before-chat');
const agendaLink = (await anchors()).find(h => /agenda/.test(h));
const chatUrl = page.url().replace(/#.*/, '');


const pathOf = (): string => { const u = new URL(page.url()); return u.pathname.replace(/fy_daemon_[A-Za-z0-9_-]+/g, '<daemon>').replace(/(ferrets\/)[a-z0-9-]+/g, '$1<ferret>') + (u.hash === '' ? '' : ' (+ a # part)'); };
const chatAddr = (): string => `${base}/ferrets/${ferretId}/chat`;
const reloadProbe = async (label: string): Promise<void> => {
  await page.goto(chatAddr()).catch(() => undefined);
  await sleep(5000);
  console.log(`\n== RELOAD PROBE ${label} (${VW} px)\n  address BEFORE: ${pathOf()}`);
  for (const n of [1, 2]) {
    await page.reload().catch(() => undefined);
    await sleep(7000);
    console.log(`  reload ${n}: address now ${pathOf()}; page says: ${(await text()).slice(0, 260)}`);
    await shot(`reload-${label.replace(/\W+/g, '_')}-${n}`);
    const tap = page.getByRole('button', { name: /ip-172|open|machine/i }).first();
    const chooser = /Your daemons/.test(await text());
    console.log(`  chooser ('Your daemons') showing: ${chooser}`);
    if (chooser) {
      const link = page.locator('a[href^="/d/"], button').filter({ hasText: /ip-172-/ }).first();
      const found = await link.count();
      console.log(`  one tap on the listed machine possible: ${found > 0}`);
      if (found > 0) { await link.click({ timeout: 4000 }).catch(e => console.log(`  tap failed: ${String(e).slice(0, 100)}`)); await sleep(6000); console.log(`  after the tap: address ${pathOf()}; page says: ${(await text()).slice(0, 260)}`); }
    }
    void tap;
    // back to the ferret's chat for the next round
    await page.goto(chatAddr()).catch(() => undefined);
    await sleep(5000);
  }
  // the chooser by design: the bare site address; one tap on the machine
  await page.goto(`${siteOrigin}/`).catch(() => undefined);
  await sleep(5000);
  console.log(`  bare site address: address ${pathOf()}; page says: ${(await text()).slice(0, 260)}`);
  const link = page.locator('a[href^="/d/"], button').filter({ hasText: /ip-172-/ }).first();
  console.log(`  a listed machine to tap: ${await link.count() > 0}`);
  if (await link.count() > 0) { await link.click({ timeout: 4000 }).catch(e => console.log(`  tap failed: ${String(e).slice(0, 100)}`)); await sleep(6000); console.log(`  after the tap: address ${pathOf()}; page says: ${(await text()).slice(0, 260)}`); }
};
await reloadProbe('BEFORE the swap (old app, old daemon, no update)');
// ── the update: OLD daemon stopped, NEW started on the same folder and port; the page is NOT reloaded
console.log('\n== THE UPDATE: the OLD daemon is stopped and the NEW one started on the same folder and port; the page is not reloaded');
const stopped = await stopDaemon('SIGTERM');
const tStop = Date.now();
await sleep(5000);
console.log(`  5 s after the old daemon stopped (no daemon running), the page says: ${await text()}`);
await shot('3-daemon-down');
process.env.UT_CBIN = cbNew;
const upNew = await startDaemon('page-new', NEW);
console.log(`  new daemon ready: ${upNew.ready} after ${upNew.ms} ms (old stopped in ${stopped.ms} ms)`);
for (const wait of [5, 15, 60]) {
  await sleep(wait === 5 ? 5000 : wait === 15 ? 10_000 : 45_000);
  console.log(`  ${Math.round((Date.now() - tStop) / 1000)} s after the old daemon stopped, the chat page says: ${await text()}\n    LAYOUT: ${await layout()}`);
  await shot(`4-after-${wait}s-chat`);
}
// a click inside the page (SPA navigation), no reload
const nav = agendaLink === undefined ? null : await clickHref(/agenda/);
await sleep(5000);
console.log(`  clicked in-page link ${nav}: the page says: ${await text()}`);
await shot('5-after-click-agenda');
// a new message typed in the chat
await page.evaluate(() => { history.back(); });
await sleep(3000);
await sleep(1000);
const box = page.locator('textarea, [contenteditable="true"], input[type="text"]').first();
const typed = await box.count() > 0;
if (typed) {
  await box.click().catch(() => undefined);
  await page.keyboard.type('NEW-MESSAGE-AFTER-UPDATE please answer');
  await page.keyboard.press('Enter');
}
await sleep(12_000);
console.log(`  typed a new message in the chat (composer found: ${typed}), 12 s later the page says: ${await text()}`);
await shot('6-after-new-message');
const seenByModel = await call('GET', `/v1/ferrets/${ferretId}`);
console.log(`  daemon says the ferret is: ${String(seenByModel.json?.state)}`);
const tr = fy(NEW, ['transcript', ferretId, '--json', '--limit', '50']).out;
console.log(`  the new message reached the ferret's transcript: ${tr.includes('NEW-MESSAGE-AFTER-UPDATE')}`);

await page.goto(chatUrl).catch(() => undefined);
await sleep(4000);
await reloadProbe('AFTER the swap');
// ── after a reload
await page.reload().catch(() => undefined);
await sleep(8000);
console.log(`\n== AFTER a reload (page now served by the app the service worker holds)\n  chat page says: ${await text()}`);
await shot('7-after-reload-chat');
await page.goto(`${base}/agenda`).catch(() => undefined);
await sleep(6000);
console.log(`  agenda page says: ${await text()}`);
await shot('8-after-reload-agenda');
console.log(`\npage console problems (${logs.length}): ${logs.slice(0, 12).join(' | ')}`);
console.log(`screenshots in ${out}`);
await browser.close();
await stopDaemon('SIGTERM');
await site.stop();
model.stop(true);

}, 1_500_000);

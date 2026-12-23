/**
 * ask.test.ts <tree> <tree> — a PAGE OF THE OLD BUILD KEPT OPEN ACROSS THE UPDATE (lizzette's check for the final update test).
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
const REPLY = 'SYNTHETIC-REPLY-ASK';
let askedOnce = false;
const fyAbs = join(cbNew, 'fy');
const model = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text) as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[] }; } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[] };
    const lastUser = JSON.stringify([...(body.messages ?? [])].reverse().find(m => m.role === 'user')?.content ?? '');
    const hasResult = lastUser.includes('tool_result');
    if (hasResult) console.log('  [model] tool result the ferret got: ' + lastUser.replace(/\\n/g, ' ').slice(0, 1200));
    const message = { id: 'msg_ask', type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: 'text', text: REPLY }], stop_reason: 'end_turn' });
    const asks = !hasResult && !askedOnce && !String(body.model ?? '').includes('haiku') && (lastUser.includes('RUN-ASK') || /turn-\d+\.md/.test(lastUser) || lastUser.includes('hi from the ask test'));
    if (asks) askedOnce = true;
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    if (asks) {
      const command = `for v in FY_SESSION_TOKEN FY_HOME FY_URL FY_TOKEN FY_PORT FY_SESSION_BOARD_CAPABILITY; do eval "x=\\\${$v-}"; if [ -n "$x" ]; then echo "$v set"; else echo "$v not set"; fi; done; echo "which fy: $(command -v fy)"; ${fyAbs} agenda add -k yesno --title "Should I go on" --premise "A ferret needs a yes or no" --context "It wants to continue with the plan after the swap" "May I continue with the plan?" 2>&1; echo "agenda add exit code: $?"; ${fyAbs} ask ls 2>&1 | head -3`;
      ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_ask', name: 'Bash', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'ask the owner' }) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    } else {
      ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: REPLY } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    }
    ev.push(['message_stop', { type: 'message_stop' }]);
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

const upA = await startDaemon('ask-a', OLD);
if (!upA.ready) throw new Error('daemon did not start');
console.log(`  fy plugin on board --no-restart -> ${JSON.stringify((fy(OLD, ['plugin', 'on', 'board', '--no-restart']).out).slice(0, 200))}`);
console.log(`  fy plugin on agenda --no-restart -> ${JSON.stringify((fy(OLD, ['plugin', 'on', 'agenda', '--no-restart']).out).slice(0, 200))}`);
await stopDaemon('SIGTERM');
const up = await startDaemon('ask-b', OLD);
if (!up.ready) throw new Error('daemon did not start');
const daemonOrigin = `http://127.0.0.1:${PORT}`;
await call('PATCH', '/v1/security', { unlockOnOpen: false });
fy(OLD, ['secret', 'set', 'PAGE_KEY'], `sk-made-up-${crypto.randomUUID()}`);
console.log(`  runtime link -> ${JSON.stringify(fy(OLD, ['runtime', 'link', 'claude-code', '--yes', '--name', 'ask-host']).out.slice(0, 80))}`);
fy(OLD, ['login', 'add', 'claude-code', '--id', 'page-env', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:PAGE_KEY}', '--env', `ANTHROPIC_BASE_URL=http://127.0.0.1:${model.port}`]);
await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
let started = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'page-env', mode: 'auto', name: 'AskFerret', prompt: 'hi from the ask test' });
for (let k = 0; k < 8 && started.status === 409; k++) { await sleep(5000); console.log(`  retry ${k + 1}: ${started.text.slice(0, 120)}`); started = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', runtime: 'page-env', mode: 'auto', name: 'AskFerret', prompt: 'hi from the ask test' }); }
const ferretId = String(started.json?.id ?? '');
say(`ferret ${ferretId} start HTTP ${started.status} ${started.status >= 300 ? started.text.slice(0, 300) : ''}`);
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
const probe = async (): Promise<string> => page.evaluate(() => {
  const marks = [...document.querySelectorAll('[data-attention],[data-badge],[data-count],[aria-label*="attention" i],[aria-label*="ask" i],[aria-label*="agenda" i],[class*="badge" i]')].map(e => `${e.tagName.toLowerCase()}[${[...e.attributes].filter(a => /^(data-|aria-label|class)/.test(a.name)).map(a => `${a.name}=${a.value.slice(0, 40)}`).join(',')}]="${(e.textContent ?? '').trim().slice(0, 30)}"`).slice(0, 14);
  return marks.join(' ¦ ');
}).catch(() => 'probe failed');
const buttonsOf = async (): Promise<string> => page.evaluate(() => [...document.querySelectorAll('button, [role=button]')].map(b => (b.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30)).filter(Boolean).slice(0, 40).join(' | ')).catch(() => '');
const report = async (label: string): Promise<void> => {
  await shot(`${VW}-${label.replace(/[^a-z0-9]+/gi, '_').slice(0, 40)}`);
  console.log(`\n== ${label} (${VW} px)\n  page says: ${(await text()).slice(0, 700)}\n  buttons: ${await buttonsOf()}\n  marks/badges: ${await probe()}\n  LAYOUT: ${await layout()}`);
};
await page.goto(base);
await sleep(7000);
await page.getByRole('button', { name: 'Skip for now' }).first().click({ timeout: 3000 }).catch(() => undefined);
await sleep(3000);
await report('BEFORE the ferret asks');
const send = fy(OLD, ['agenda', 'add', '--session', ferretId, '-k', 'yesno', '--title', 'Should I go on', '--premise', 'A ferret needs a yes or no', '--context', 'It wants to continue with the plan after the swap', 'May I continue with the plan?']);
console.log(`  agenda add as that ferret's session (raised by the rig, the ferret's own shell was refused: its turn had ended) -> exit ${send.code}: ${(send.out + send.err).replace(/\s+/g, ' ').slice(0, 200)}`);
await sleep(15_000);
await report('AFTER the ferret asked (home)');
const linksNow = async (): Promise<string[]> => page.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')].map(x => (x as HTMLAnchorElement).getAttribute('href') ?? '').filter(h => h.startsWith('/d/')))]);
console.log(`  in-app links on the home: ${(await linksNow()).join(' ')}`);
// a menu button (phone) may hide the links
const menu = page.getByRole('button', { name: /menu|navigation|open/i }).first();
if (await menu.count() > 0) { await menu.click({ timeout: 3000 }).catch(() => undefined); await sleep(1500); console.log(`  after opening a menu button: links ${(await linksNow()).join(' ')}`); await report('MENU OPEN'); }
const itemsList = fy(OLD, ['agenda', 'ls', '--session', ferretId]);
console.log(`  fy agenda ls -> ${(itemsList.out + itemsList.err).replace(/\s+/g, ' ').slice(0, 300)}`);
const visit = [...new Set((await linksNow()).filter(h => /agenda|ask|attention|inbox|ferret|work|board|today/i.test(h)))].slice(0, 6);
for (const href of visit) {
  await page.goto(`${siteOrigin}${href}`).catch(() => undefined);
  await sleep(6000);
  await report(`PAGE ${href}`);
}
// the ferret list row: any mark/number next to the ferret, then answer the item from the Agenda page
await page.goto(`${base}/agenda`).catch(() => undefined);
await sleep(5000);
const rowText = await page.evaluate(() => [...document.querySelectorAll('li, [role=listitem], a[href*="/ferrets/"]')].filter(e => /From the Ask Test|AskFerret/i.test(e.textContent ?? '')).map(e => `${e.tagName.toLowerCase()}[${[...e.attributes].map(a => a.name + '=' + a.value.slice(0, 40)).join(',')}]="${(e.textContent ?? '').trim().slice(0, 80)}" children:${[...e.querySelectorAll('*')].filter(c => /badge|mark|dot|count|attention|ask/i.test(c.className?.toString?.() ?? '')).map(c => (c.className?.toString?.() ?? '').slice(0, 40) + ':' + (c.textContent ?? '').trim().slice(0, 10)).join(';')}`).slice(0, 4).join(' ¦ '));
console.log(`  ferret rows in the list: ${rowText}`);
await shot(`${VW}-agenda-with-item`);
const itemBtn = page.getByRole('button', { name: /May I continue with the plan/ }).first();
if (await itemBtn.count() > 0) { await itemBtn.click({ timeout: 4000 }).catch(() => undefined); await sleep(2500); await report('ITEM OPENED'); await shot(`${VW}-item-opened`); }
for (const name of [/^yes$/i, /\byes\b/i, /approve|continue|go on|ok/i]) {
  const b = page.getByRole('button', { name }).first();
  if (await b.count() > 0) { console.log(`  clicking the button ${name}`); await b.click({ timeout: 4000 }).catch(e => console.log(`  click failed: ${String(e).slice(0, 100)}`)); await sleep(6000); await report('AFTER answering'); await shot(`${VW}-after-answer`); break; }
}
console.log(`  fy agenda ls after clicking -> ${(fy(OLD, ['agenda', 'ls', '--session', ferretId]).out).replace(/\s+/g, ' ').slice(0, 250)}`);
// answer: click the first yes-like button
const yes = page.getByRole('button', { name: /^(yes|approve|ok|go on|continue)/i }).first();
const yesCount = await yes.count();
console.log(`  a yes-like button found: ${yesCount > 0}`);
if (yesCount > 0) { await yes.click().catch(e => console.log(`  click failed: ${String(e).slice(0, 120)}`)); await sleep(8000); await report('AFTER answering'); }
const after = fy(OLD, ['agenda', 'ls', '--session', ferretId]);
console.log(`  fy agenda ls after answer -> ${(after.out + after.err).replace(/\s+/g, ' ').slice(0, 300)}`);
console.log(`\npage console problems (${logs.length}): ${logs.slice(0, 10).join(' | ')}`);
await browser.close();
await stopDaemon('SIGTERM');
await site.stop();
model.stop(true);

}, 1_500_000);

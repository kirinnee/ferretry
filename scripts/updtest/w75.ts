import { execSync } from "node:child_process"; import { spawn } from "node:child_process";
// PR 4804 walk (rows 1-8 by command). Made-up sign-ins only; the company is company.ts in this network space.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HOME, USER_HOME, PROJ, U, call, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon, envFor } from './lib.ts';

const TREE = process.env.UT_TREE_KEY as string;
const out = (s: string): void => console.log(s);
prepWorld();
const restored = process.env.UT_RESTORED === '1';
let up = await startDaemon('d1', TREE); out(`daemon ready=${up.ready} on home ${HOME}`); if (!up.ready) process.exit(2);
out('  relay lines: ' + readFileSync(join(HOME, 'logs', 'fyd.log'), 'utf8').split('\n').filter(l => /relay entry|dialling/i.test(l)).slice(-2).map(l => (l.match(/"message":"([^"]{0,90})/) ?? [])[1]).join(' // '));
const { chromium } = await import('playwright-core');
const APP = 'https://ferretry-v5.pages.dev';
const FYV = (args: string[], input?: string): { code: number; text: string } => { const r = fy(TREE, args, input); return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() }; };
const enc = encodeURIComponent;
// the app, served at its real address
const rootD = U; const portFile = join(rootD, 'site-port.txt'); const childTest = join(rootD, 'site-child.test.ts');
writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + TREE + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(2_400_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(2_000_000); });\n");
const child = spawn('bash', ['-c', `cd /home/kirin/updtest/wt-${TREE} && direnv exec . bun test --timeout 2300000 ${childTest} > ${rootD}/site-child.log 2>&1`], { stdio: 'ignore' });
for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
if (!existsSync(portFile)) { out('SITE BUILD FAILED'); process.exit(3); }
const local = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--host-resolver-rules=MAP *.workers.dev 127.0.0.1:9, MAP *.trycloudflare.com 127.0.0.1:9'] });
const W = Number(process.env.UT_JW ?? '1280');
const ctx = await browser.newContext({ viewport: { width: W, height: W < 500 ? 844 : 900 }, deviceScaleFactor: W < 500 ? 2 : 1, isMobile: W < 500, hasTouch: W < 500, serviceWorkers: 'block' });
for (const perm of ['local-network-access', 'loopback-network', 'local-network']) await ctx.grantPermissions([perm], { origin: APP }).catch(() => undefined);
await ctx.route(u => u.origin === APP, async route => { const u = new URL(route.request().url()); try { const r = await fetch(local + u.pathname + u.search, { method: route.request().method() }); const body = Buffer.from(await r.arrayBuffer()); const headers: Record<string, string> = {}; r.headers.forEach((v, k) => { if (!/^(content-encoding|content-length|transfer-encoding)$/i.test(k)) headers[k] = v; }); await route.fulfill({ status: r.status, headers, body }); } catch { await route.abort(); } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page); await cdp.send('WebAuthn.enable');
const auth = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
let asserted = 0, registered = 0; cdp.on('WebAuthn.credentialAsserted', () => { asserted++; }); cdp.on('WebAuthn.credentialAdded', () => { registered++; });
const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const ui = async (label: string, max = 700): Promise<void> => { const body = clean(await page.locator('body').innerText().catch(() => '')); const btns = await page.evaluate(() => [...document.querySelectorAll('button,a[href],input,textarea,select,[role=switch],[role=checkbox]')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => { const h = e as HTMLInputElement; return `${e.tagName.toLowerCase()}[${h.type ?? ''}]:${(h.innerText || h.value || h.getAttribute('aria-label') || h.name || h.placeholder || '').toString().replace(/\s+/g, ' ').slice(0, 50) + (h.tagName === 'INPUT' ? '=' + h.value.slice(0, 40) : '')}`; }).slice(0, 120)).catch(() => [] as string[]); out(`  [${label}] text: ${body.slice(0, max)}\n      controls: ${btns.join(' | ')}`); };
// pair
{ const mint = await call('POST', '/v1/pair/code', { form: 'phone' }); const pu = String((mint.json as { pairUrl?: string })?.pairUrl ?? ''); const code = String((mint.json as { code?: string })?.code ?? '');
  const fp = new Map(new URL(pu).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
  await page.goto(APP + '/pair'); await page.evaluate(h => { window.location.hash = h; }, 'v1;url=' + encodeURIComponent('http://127.0.0.1:' + process.env.UT_PORT) + ';code=' + code + ';fp=' + fp);
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30000 }); await sleep(1500); await page.getByRole('button', { name: 'Connect', exact: true }).click(); await sleep(6000); await ui('after Connect', 500); }
for (let i = 0; i < 3; i++) { const add = page.getByRole('button', { name: /Add a passkey|Create a passkey|Set up a passkey|Add passkey|Use a passkey|Register/i }).first(); if (await add.isVisible().catch(() => false)) { out('  pressing: ' + (await add.innerText())); await add.click(); await sleep(4000); } }
await ui('after passkey offer', 500); out(`  passkeys registered by the virtual authenticator: ${registered}`);
{ const un = page.getByRole('button', { name: 'Unlock this device' }); if (await un.isVisible().catch(() => false)) { await un.click(); await sleep(4000); out(`  unlock pressed; asserted ${asserted}`); } const co = page.getByRole('button', { name: 'Continue' }); if (await co.isVisible().catch(() => false)) { await co.click(); await sleep(2000); } }
const skip = page.getByRole('button', { name: 'Skip for now' }); if (await skip.isVisible().catch(() => false)) await skip.click(); await sleep(1500);
const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
const sleepMs = sleep;
// ---- the page walk over a restored home: census of every page + CLI reads beside it
const route = (p: string): string => `${APP}/d/${enc(daemonId)}${p}`;
const settle = async (p: string, ms = 6000): Promise<void> => { await page.goto('about:blank'); await page.goto(route(p)); await sleepMs(ms); const nn = page.getByRole('button', { name: 'Not now' }); if (await nn.isVisible().catch(() => false)) { await nn.click(); await sleepMs(1000); } };
const census = async (label: string, p: string, max = 500): Promise<void> => {
  await settle(p);
  const info = await page.evaluate(() => { const m = document.querySelector('main') ?? document.body; const cnt = (s: string): number => m.querySelectorAll(s).length; return { links: cnt('a[href]'), buttons: cnt('button'), li: cnt('li'), article: cnt('article,[role=article],[role=listitem],[data-card],[data-item]'), rows: cnt('tr'), text: (m as HTMLElement).innerText.replace(/\s+/g, ' ').trim() }; });
  out(`  [${label}] ${p}  links=${info.links} buttons=${info.buttons} li=${info.li} cards=${info.article} rows=${info.rows}\n      ${info.text.slice(0, max)}`);
  await page.screenshot({ path: join(U, `w70-${label.replace(/\W+/g, '-')}-${W}.png`) });
};
out('=== U4 review mark: DOM, not only visible text');
const look = async (label: string, url: string): Promise<void> => {
  await page.goto('about:blank'); await page.goto(url); await sleepMs(6000);
  const html = await page.content(); const vis = clean(await page.locator('body').innerText().catch(() => ''));
  const hits = [...html.matchAll(/[^<>"]{0,60}reviewed[^<>"]{0,60}/gi)].map(m => m[0].replace(/\s+/g, ' ')).slice(0, 6);
  const marks = await page.evaluate(() => [...document.querySelectorAll('[aria-label],[title],[data-badge],[data-testid]')].map(e => [e.getAttribute('aria-label'), e.getAttribute('title'), e.getAttribute('data-badge'), e.getAttribute('data-testid')].filter(Boolean).join('|')).filter(s => /review/i.test(s)).slice(0, 8));
  out(`  ${label}: visible text has "reviewed": ${/reviewed/i.test(vis)}; html hits: ${JSON.stringify(hits)}; attribute hits: ${JSON.stringify(marks)}`);
  await page.screenshot({ path: join(U, 'w75-' + label.replace(/\W+/g, '-') + '-' + W + '.png') });
};
const bj = JSON.parse(fy(TREE, ['board', '--project', 'all', '--json']).out) as { tasks: Record<string, unknown>[] };
out('  CLI badges: ' + bj.tasks.map(tk => `${tk.id}:${JSON.stringify(tk.badges)}`).join(' '));
await look('board', route('/board'));
await settle('/board', 9000);
{ const scripts: string[] = await page.evaluate(() => [...document.querySelectorAll('script[src]')].map(s => (s as HTMLScriptElement).src));
  out('  (1) scripts the page loaded: ' + scripts.map(s => s.replace(/^https?:\/\/[^/]+/, '')).join(' '));
  const found = await page.evaluate(async (list: string[]) => { const res: string[] = []; for (const s of list) { try { const txt = await (await fetch(s)).text(); res.push(s.split('/').pop() + ': bytes ' + txt.length + ' has "Built, not reviewed": ' + txt.includes('Built, not reviewed')); } catch (e) { res.push(s + ' ERR'); } } return res; }, scripts);
  out('  (1) bundle check: ' + found.join(' | '));
  const chunks: string[] = await page.evaluate(() => performance.getEntriesByType('resource').map(r => r.name).filter(n => /\.js(\?|$)/.test(n)));
  const hit = await page.evaluate(async (list: string[]) => { const out2: string[] = []; for (const s of list) { try { const txt = await (await fetch(s)).text(); const marks = ['Built, not reviewed', 'waiting for a slot', 'Review rounds'].filter(m => txt.includes(m)); if (marks.length > 0) out2.push((s.split('/').pop() ?? s) + ' => ' + marks.join(' + ')); } catch { /* skip */ } } return out2; }, chunks);
  out('  (1) js files loaded by the page: ' + chunks.length + '; those containing "Built, not reviewed": ' + JSON.stringify(hit)); }
// (3) open the Built lane (at 390 one lane is drawn at a time)
{ const cands = [page.getByRole('tab', { name: /^Built/ }), page.getByRole('button', { name: /^Built/ }), page.getByText(/^Built\s*\d+$/)]; let done = false; for (const c of cands) { const el = c.first(); if (await el.isVisible().catch(() => false)) { await el.click().catch(() => undefined); out('  opened the Built lane by: ' + (await el.innerText().catch(() => '?')).replace(/\s+/g, ' ')); done = true; break; } } if (!done) out('  could not find a Built lane control'); await sleepMs(3500); out('  Built lane view text: ' + clean(await page.locator('main').first().innerText().catch(() => '')).slice(0, 500)); await page.screenshot({ path: join(U, 'w75-built-' + W + '.png') }); }
for (const id of ['F14', 'F17', 'F1']) { const tile = page.locator('li[data-task="' + id + '"], a[href*="/board/' + id + '"]').first(); const n = await page.locator('a[href*="/board/' + id + '"]').count(); out('  TILE ' + id + ' (links ' + n + '): ' + (n > 0 ? clean(await tile.innerText().catch(() => '')) + ' || html: ' + clean(await tile.evaluate((e: Element) => e.outerHTML).catch(() => '')).slice(0, 700) : '(no tile link)')); }
{ const w = await page.evaluate(() => [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && /Built|reviewed/i.test(e.textContent ?? '')).map(e => (e.textContent ?? '').trim().slice(0, 60)).slice(0, 12)); { const idb = await page.evaluate(async () => {
    const res: string[] = []; const dbs = (await (indexedDB as unknown as { databases?: () => Promise<{ name?: string }[]> }).databases?.()) ?? [];
    for (const d of dbs) { if (!d.name) continue; try { const db: IDBDatabase = await new Promise((ok, no) => { const r = indexedDB.open(d.name as string); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
        for (const s of Array.from(db.objectStoreNames)) { const all: unknown[] = await new Promise(ok => { try { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => ok(q.result as unknown[]); q.onerror = () => ok([]); } catch { ok([]); } }); const txt = JSON.stringify(all, (_k, v) => (typeof v === 'bigint' ? 0 : v instanceof Uint8Array || v instanceof ArrayBuffer ? 'bin' : v)) ?? ''; res.push(d.name + '/' + s + ': ' + all.length + ' rows, ' + txt.length + ' chars, has not-reviewed=' + txt.includes('not-reviewed') + ', has F14=' + txt.includes('F14') + ', has "badges"=' + txt.includes('badges')); }
        db.close(); } catch (e) { res.push(d.name + ': ERR ' + String(e).slice(0, 60)); } }
    const ls = Object.keys(localStorage).map(k => k + '=' + (localStorage.getItem(k) ?? '').length + ' chars, not-reviewed=' + (localStorage.getItem(k) ?? '').includes('not-reviewed'));
    return { dbs: res, ls }; });
  out('  (2b) browser data (IndexedDB): ' + JSON.stringify(idb.dbs)); out('  (2b) localStorage: ' + JSON.stringify(idb.ls).slice(0, 600)); }
out('  leaf texts with Built/reviewed: ' + JSON.stringify(w)); }
for (const id of ['F14', 'F1', 'F2', 'F17', 'F16', 'F3', 'F5']) await look('card ' + id, route('/board/' + id));
await look('table view', route('/board') + '?view=table');
await browser.close(); child.kill('SIGTERM');
out('W75 DONE');

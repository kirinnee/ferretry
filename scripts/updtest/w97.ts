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

const scrubNames = async (): Promise<void> => { await page.evaluate(() => { const run = (): void => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const nodes: Text[] = []; while (w.nextNode()) nodes.push(w.currentNode as Text); for (const n of nodes) { const v = n.nodeValue ?? ''; const r = v.replace(/ip-\d+-\d+-\d+-\d+/gi, 'kitchen-computer'); if (r !== v) n.nodeValue = r; } }; run(); const g = window as unknown as { __scr?: number }; if (!g.__scr) g.__scr = window.setInterval(run, 30); }); await sleepMs(400); };
const shot = async (name: string, full = false): Promise<void> => { await scrubNames(); await page.screenshot({ path: join(U, name + '-' + W + '.png'), fullPage: full, mask: [page.locator('text=/home/kirin/'), page.locator('text=/updtest/')], maskColor: '#d9d4e6' }); };
const stopRow = (): ReturnType<typeof page.locator> => page.locator('li, article, [role=listitem], div').filter({ hasText: /A stop needs you/ }).last();
const bodyText = async (): Promise<string> => clean(await page.locator('body').innerText().catch(() => ''));
out('=== LOOK 2: fy warden stops');
out('  fy warden --help: ' + FYV(['warden', '--help']).text.slice(0, 700));
out('  fy warden stops: ' + FYV(['warden', 'stops']).text.slice(0, 1200));
out('  fy warden stops --json: ' + FYV(['warden', 'stops', '--json']).text.slice(0, 1500));
out('=== LOOK 1: the stop row at ' + W);
await settle('/agenda', 7000); await scrubNames();
{ const t = await bodyText(); const i = t.indexOf('A stop needs you'); out('  row on the agenda: ' + (i < 0 ? 'NOT FOUND' : t.slice(i, i + 420))); out('  Needs-an-answer / Requests counts: ' + (t.match(/Requests \d+/) ?? ['?'])[0] + ' | ' + (t.match(/Needs an answer \d+/) ?? ['?'])[0]); }
await shot('w92-agenda-before');
{ const r = stopRow(); const op = r.getByRole('button', { name: /^Open/ }).first(); out('  Open button visible: ' + (await op.isVisible().catch(() => false))); if (await op.isVisible().catch(() => false)) { await op.click().catch(() => undefined); await sleepMs(3500); } }
{ const t = await bodyText(); const i = t.indexOf('A stop needs you'); out('  OPENED page text: ' + t.slice(Math.max(0, i), Math.max(0, i) + 1100)); out('  buttons on it: ' + (await page.evaluate(() => [...document.querySelectorAll('main button, [role=dialog] button')].map(b => (b.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 20).join(' | ')))); }
await shot('w92-stop-opened');
out('=== LOOK 1b: start merissa again BEFORE Mark as done, wait 60 s');
{ const sj = FYV(['warden', 'stops', '--json']).text; const sid = (sj.match(/warden:died:([a-z0-9]+-[a-f0-9]+):/) ?? [])[1] ?? ''; const m = { raisedByName: 'merissa' }; out('  merissa session id from the agenda: ' + sid + ' (' + String(m.raisedByName) + ')');
  out('  fy resume --help: ' + FYV(['resume', '--help']).text.slice(0, 600));
  out('  fy status for merissa BEFORE: ' + FYV(['status', '--json']).text.slice(0, 0) + clean(FYV(['status']).text).slice(0, 0));
  const rr = FYV(['resume', sid]); out('  fy resume ' + sid + ': rc=' + rr.code + ' ' + rr.text.slice(0, 500));
  const t0 = Date.now(); let lineGoneAt = -1; let itemGoneAt = -1; for (let k = 0; k < 24; k++) { await sleepMs(5000); const s2 = FYV(['warden', 'stops']).text; const sec = Math.round((Date.now() - t0) / 1000); if (lineGoneAt < 0 && !/merissa/i.test(s2)) { lineGoneAt = sec; out('  LINE GONE from fy warden stops at +' + sec + ' s: ' + s2.slice(0, 160)); } if (lineGoneAt >= 0 && itemGoneAt < 0) { await settle('/agenda', 2500); const tx = await bodyText(); if (!tx.includes('A stop needs you')) { itemGoneAt = Math.round((Date.now() - t0) / 1000); out('  ITEM GONE from the agenda page at +' + itemGoneAt + ' s; ' + (tx.match(/Requests \d+/) ?? ['?'])[0]); break; } } } out('  RESULT: line gone at ' + lineGoneAt + ' s, item gone at ' + itemGoneAt + ' s (-1 = not within 2 min)');
  
  const st = FYV(['status']).text; const mi = st.search(/merissa/i); out('  status line of merissa after 60 s: ' + (mi < 0 ? '(not listed)' : st.slice(Math.max(0, mi - 40), mi + 160)));
  await settle('/agenda', 6000); await scrubNames(); const tt = await bodyText(); out('  AFTER resume + 60 s: stop row still there = ' + tt.includes('A stop needs you') + '; ' + (tt.match(/Requests \d+/) ?? ['?'])[0]); out('  CLI warden stops after resume: ' + FYV(['warden', 'stops']).text.slice(0, 500)); }
{ const mk = page.getByRole('button', { name: /^(Mark as done|Done)$/ }).first(); out('  Mark as done visible: ' + (await mk.isVisible().catch(() => false))); if (await mk.isVisible().catch(() => false)) { await mk.click().catch(() => undefined); await sleepMs(3500); const dq = page.locator('[data-step-up-dialog]'); if (await dq.isVisible().catch(() => false)) { out('  needed a passkey window: ' + clean(await dq.innerText()).slice(0, 160)); const bb = dq.getByRole('button', { name: /passkey|continue|unlock/i }).first(); await bb.click().catch(() => undefined); await sleepMs(4000); } } }
await settle('/agenda', 6000); await scrubNames();
{ const t = await bodyText(); out('  AFTER Mark as done: stop row still there = ' + t.includes('A stop needs you') + '; ' + (t.match(/Requests \d+/) ?? ['?'])[0]); }
out('  CLI warden stops after: ' + FYV(['warden', 'stops']).text.slice(0, 500));
out('=== restart the daemon once');
await stopDaemon('SIGTERM'); await sleepMs(2500); up = await startDaemon('d2', TREE); out('  daemon ready=' + up.ready); if (!up.ready) process.exit(2);
await sleepMs(30000);
await settle('/agenda', 8000); await scrubNames();
{ const t = await bodyText(); out('  AFTER restart: stop row there = ' + t.includes('A stop needs you') + '; ' + (t.match(/Requests \d+/) ?? ['?'])[0]); }
await sleepMs(60000); await settle('/agenda', 6000);
{ const t = await bodyText(); out('  1.5 min after restart: stop row there = ' + t.includes('A stop needs you') + '; ' + (t.match(/Requests \d+/) ?? ['?'])[0]); }
out('  CLI warden stops after restart: ' + FYV(['warden', 'stops']).text.slice(0, 500));
out('=== LOOK 3: Done tab "It runs again" rows');
{ const tb = page.getByRole('tab', { name: /^Done/ }).or(page.getByRole('button', { name: /^Done/ })).or(page.getByText('Done', { exact: true })).first(); if (await tb.isVisible().catch(() => false)) { await tb.click(); await sleepMs(3000); } const t = await bodyText(); out('  Done tab: "It runs again" rows = ' + (t.match(/It runs again/g) ?? []).length + '; "died" = ' + (t.match(/ died /g) ?? []).length + '; head: ' + t.slice(0, 300)); await shot('w92-done'); }
out('=== Warden page at ' + W);
await settle('/settings/warden/warden', 7000); await scrubNames();
{ const t = await bodyText(); const wi = Math.max(0, t.search(/WHAT HAPPENS TO A FLAG/i)); out('  WARDEN PAGE: ' + t.slice(wi, wi + 2200)); }
await shot('w92-warden', true);
await browser.close(); child.kill('SIGTERM'); await stopDaemon('SIGTERM').catch(() => undefined);
out('W97 DONE');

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
// ---- phase OLD: answers and a note written under the OLD build, on the same home
const OLD_CBIN = process.env.UT_OLD_CBIN as string; const NEW_CBIN = process.env.UT_CBIN as string;
const FYO = (args: string[], input?: string): { code: number; text: string } => { const r = fy(TREE, args, input); return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() }; };
process.env.UT_CBIN = OLD_CBIN;
const upo = await startDaemon('o1', TREE); out(`OLD daemon ready=${upo.ready} home ${HOME}`); if (!upo.ready) process.exit(2);
const rawo = JSON.parse(fy(TREE, ['agenda', '--json']).out) as { sessions: { sessionId: string; items: { id: string; kind?: string; subject?: string }[] }[] };
const SESS = rawo.sessions[0]?.sessionId ?? ''; const itso = rawo.sessions.flatMap(s => s.items);
const perm = itso.find(i => i.kind === 'permission'); const choice = itso.find(i => i.kind === 'choice');
out(`  OLD before: ${itso.length} open; session ${SESS}; history: ${FYO(['agenda', 'history', '--session', SESS]).text.slice(0, 120)}`);
if (perm) out(`  OLD: approve ${perm.id} "${perm.subject}": ` + FYO(['agenda', 'done', perm.id, '--approve', '--note', 'made-up yes under OLD', '--session', SESS]).text.slice(0, 150));
if (choice) out(`  OLD: answer ${choice.id} "${choice.subject}": ` + FYO(['agenda', 'done', choice.id, '--note', 'made-up answer under OLD', '--session', SESS]).text.slice(0, 150));
out('  OLD: note on B1: ' + FYO(['task', 'note', 'B1', 'a made-up note written under OLD']).text.slice(0, 150));
await stopDaemon('SIGTERM'); await sleep(2000);
process.env.UT_CBIN = NEW_CBIN;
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
// ---- measures
const idsOf = (txt: string): string[] => [...new Set(txt.match(/\bA\d+\b/g) ?? [])].sort();
const measure = (label: string): { open: string[]; hist: string[]; unscoped: string[] } => {
  const open = (() => { try { const j = JSON.parse(fy(TREE, ['agenda', 'ls', '--json', '--session', SESS]).out) as { sessions?: { items: { id: string }[] }[]; items?: { id: string }[] }; return (j.sessions ?? [{ items: j.items ?? [] }]).flatMap(s => s.items.map(i => i.id)).sort(); } catch { return ['?']; } })();
  const hist = idsOf(FYV(['agenda', 'history', '--session', SESS]).text);
  const unscoped = (() => { try { const j = JSON.parse(fy(TREE, ['agenda', '--json']).out) as { sessions: { items: { id: string }[] }[] }; return j.sessions.flatMap(s => s.items.map(i => i.id)).sort(); } catch { return ['?']; } })();
  out(`  [${label}] scoped open=${open.length} (${open.join(' ')}) | history ${hist.length}: ${hist.join(' ')} | unscoped "fy agenda --json" lists ${unscoped.length} (${unscoped.join(' ')})`);
  return { open, hist, unscoped };
};
out('\n=== (1)+(2): under T, same home as OLD');
const m0 = measure('T before the page act');
await settle('/agenda', 6000);
out('  Done tab BEFORE: ' + await (async () => { const t = page.getByRole('button', { name: /^Done/ }).first(); if (await t.isVisible().catch(() => false)) { await t.click(); await sleepMs(2500); } return clean(await page.locator('main').first().innerText().catch(() => '')).slice(0, 900); })());
await settle('/agenda', 5000);
const ap = page.getByRole('button', { name: 'Approve', exact: true }).first();
let approvedTitle = '(none)';
if (await ap.isVisible().catch(() => false)) {
  approvedTitle = clean(await ap.evaluate((b: Element) => { let e: Element | null = b; for (let i = 0; i < 5 && e; i++) { e = e.parentElement; if (e && (e.textContent ?? '').length > 30) return (e.textContent ?? '').slice(0, 160); } return ''; }));
  out('  page Approve on row: ' + approvedTitle);
  await ap.click(); await sleepMs(3500);
  const dq = page.locator('[data-step-up-dialog]'); if (await dq.isVisible().catch(() => false)) { out('  a passkey window came: ' + clean(await dq.innerText()).slice(0, 160)); const bb = dq.getByRole('button', { name: /use passkey|add a passkey|continue/i }).first(); if (await bb.isVisible().catch(() => false)) { await bb.click(); await sleepMs(4000); } }
} else out('  NO Approve button visible');
out('  page after Approve: ' + clean(await page.locator('main').first().innerText()).slice(0, 220));
const m1 = measure('T after the page Approve');
const gone = m0.open.filter(x => !m1.open.includes(x)); const goneU = m0.unscoped.filter(x => !m1.unscoped.includes(x));
out(`  items that left the scoped open list: ${gone.join(' ') || '(none)'}; left the unscoped list: ${goneU.join(' ') || '(none)'}; now in history: ${m1.hist.filter(x => !m0.hist.includes(x)).join(' ') || '(none)'}`);
out('  history text (first 600): ' + FYV(['agenda', 'history', '--session', SESS]).text.slice(0, 600));
// restart the daemon once
await stopDaemon('SIGTERM'); await sleep(2000); up = await startDaemon('d2', TREE); out(`  daemon restarted ready=${up.ready}`);
const m2 = measure('T after ONE daemon restart');
out(`  same as before restart? open ${JSON.stringify(m1.open) === JSON.stringify(m2.open)}, history ${JSON.stringify(m1.hist) === JSON.stringify(m2.hist)}`);
// the page, after the restart: Requests count, Done tab with text
await page.goto('about:blank'); await sleepMs(500);
{ const mint = await call('GET', '/v1/pair/identity'); void mint; }
await settle('/agenda', 8000);
out('  page /agenda after restart: ' + clean(await page.locator('main').first().innerText().catch(() => '')).slice(0, 200));
{ const t = page.getByRole('button', { name: /^Done/ }).first(); if (await t.isVisible().catch(() => false)) { await t.click(); await sleepMs(3000); } out('  DONE TAB after restart: ' + clean(await page.locator('main').first().innerText().catch(() => '')).slice(0, 1100)); await page.screenshot({ path: join(U, `w73-done-${W}.png`) }); }
out('\n=== (3) a card note on the page');
await settle('/board', 6000);
{ const h = await page.evaluate(() => [...document.querySelectorAll('main a[href*="/board/"]')].map(a => a.getAttribute('href') ?? '').find(x => /\/board\/B1\b/.test(x)) ?? '');
  out('  B1 link: ' + h);
  if (h !== '') { await page.goto('about:blank'); await page.goto(APP + h); await sleepMs(6000); const txt = clean(await page.locator('main, body').first().innerText().catch(() => '')); out('  B1 page text: ' + txt.slice(0, 1200)); out(`  note words found on the page: "a made-up note written under OLD" -> ${txt.includes('a made-up note written under OLD')}`); await page.screenshot({ path: join(U, `w73-card-${W}.png`) }); } }
await browser.close(); child.kill('SIGTERM');
out('W73 DONE');

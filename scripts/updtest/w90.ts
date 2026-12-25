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
out('\n=== CLI reads');
out('  fy agenda --help: ' + FYV(['agenda', '--help']).text.slice(0, 1800));
const ag = FYV(['agenda', '--json']); out(`  fy agenda --json: rc=${ag.code} len=${ag.text.length} ${ag.text.slice(0, 600)}`);
const bd = FYV(['board', '--project', 'all', '--json']); out(`  fy board --project all --json: rc=${bd.code} len=${bd.text.length} ${bd.text.slice(0, 500)}`);
{
  const agJ = JSON.parse((fy(TREE, ['agenda', '--json']).out) || '{}') as { sessions?: { sessionId: string; items: { id: string; subject?: string; kind?: string; state?: string; status?: string; ask?: { kind?: string } }[] }[] };
  const items = (agJ.sessions ?? []).flatMap(s => s.items.map(i => ({ ...i, session: s.sessionId })));
  const by = (k: (i: (typeof items)[number]) => string): string => { const m = new Map<string, number>(); for (const i of items) m.set(k(i), (m.get(k(i)) ?? 0) + 1); return [...m].map(([x, n]) => x + '=' + n).join(' '); };
  out(`  CLI AGENDA: ${items.length} items in ${(agJ.sessions ?? []).length} session(s); by kind: ${by(i => String(i.ask?.kind ?? i.kind ?? '?'))}; by state: ${by(i => String(i.state ?? i.status ?? '?'))}`);
  (globalThis as unknown as { __cliSubjects: string[] }).__cliSubjects = items.map(i => String(i.subject ?? ''));
  out('  CLI AGENDA ids: ' + items.map(i => i.id).sort().join(' '));
  const bdJ = JSON.parse((fy(TREE, ['board', '--project', 'all', '--json']).out) || '{}') as { tasks?: { id: string; laneId: string; title: string }[]; counts?: unknown };
  const lanes = new Map<string, number>(); for (const k of bdJ.tasks ?? []) lanes.set(k.laneId, (lanes.get(k.laneId) ?? 0) + 1);
  out(`  CLI BOARD: ${(bdJ.tasks ?? []).length} tasks; by lane: ${[...lanes].map(([x, n]) => x + '=' + n).join(' ') || '-'}; ids: ${(bdJ.tasks ?? []).map(k => k.id).join(' ')}; counts ${JSON.stringify(bdJ.counts)}`);
  out('  CLI projects: ' + FYV(['project', 'list']).text.slice(0, 300));
  out('  CLI logins: ' + FYV(['login', 'ls']).text.slice(0, 120) + ' ... runtimes: ' + FYV(['runtime', 'ls']).text.slice(0, 120));
}
out('\n=== PAGES at width ' + W);
await settle('/asks'); { const lk = page.getByRole('link', { name: /Open Agenda/i }).first(); if (await lk.isVisible().catch(() => false)) { await lk.click(); await sleepMs(6000); out('  agenda page url: ' + page.url().replace(/\/d\/[^/]+/, '/d/<id>')); } }
{ const info = await page.evaluate(() => { const m = document.querySelector('main') ?? document.body; return { text: (m as HTMLElement).innerText.replace(/\s+/g, ' ').trim(), links: [...m.querySelectorAll('a[href]')].map(a => (a.getAttribute('href') ?? '').replace(/\/d\/[^/]+/, '/d/<id>') + ' ' + (a.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50)), buttons: [...m.querySelectorAll('button')].map(b => (b.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)) }; }); out('  agenda text: ' + info.text.slice(0, 1800)); out('  agenda links: ' + info.links.slice(0, 40).join(' | ')); out('  agenda buttons: ' + info.buttons.slice(0, 40).join(' | ')); await page.screenshot({ path: join(U, 'w70-agenda-' + W + '.png'), fullPage: true }); }
{
  const subjects = (globalThis as unknown as { __cliSubjects: string[] }).__cliSubjects;
  const seen = new Map<string, string[]>();
  for (const tab of ['Needs an answer', 'Updates', 'Later', 'Done']) {
    const tb = page.getByRole('button', { name: new RegExp('^' + tab) }).first(); if (await tb.isVisible().catch(() => false)) { await tb.click(); await sleepMs(2500); }
    const titles: string[] = await page.evaluate(() => [...document.querySelectorAll('main button, main [role=button], main li')].map(e => (e.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(x => /old-0cea|decide|permission|please|approve/i.test(x)).map(x => x.slice(0, 110)));
    seen.set(tab, [...new Set(titles)]); out(`  page tab "${tab}": ${seen.get(tab)!.length} distinct rows`);
  }
  const pageSet = new Set([...seen.values()].flat().map(x => x.replace(/\s+(Jazmin|\w+)\s+\d+[mhd].*$/, '').replace(/^.*?(Please decide[^.]*\.?\s*\d*\.?)/, '$1').trim()));
  out('  page rows (cleaned, first 30): ' + [...pageSet].slice(0, 30).join(' | '));
  const missing = subjects.filter(s => ![...pageSet].some(p => p.includes(s.slice(0, 30)))); out(`  CLI subjects not found by words on the page: ${missing.length} ${missing.slice(0, 8).join(' | ')}`);
}
{ try { const j = JSON.parse(fy(TREE, ['agenda', '--json']).out) as { sessions: { items: Record<string, unknown>[] }[] }; const its = j.sessions.flatMap(x => x.items); out('  AGENDA items by CLI: ' + its.length + '; kinds: ' + JSON.stringify(its.reduce((a: Record<string, number>, it) => { const k = String(it.kind ?? it.type ?? '?'); a[k] = (a[k] ?? 0) + 1; return a; }, {})) + '; ids: ' + its.map(i => String(i.id)).join(' ')); out('  AGENDA first item keys: ' + Object.keys(its[0] ?? {}).join(',')); } catch (e) { out('  agenda read failed ' + String(e)); } }
// ---- open every agenda row, answer one
{
  await settle('/agenda', 7000);
  const rowSel = 'main button:has-text("old-0cea"), main [role=button]:has-text("old-0cea")';
  const n0 = await page.locator(rowSel).count(); out('  AGENDA rows by selector: ' + n0);
  const opened: string[] = []; const failed: string[] = [];
  for (let r = 0; r < Math.min(n0, 40); r++) {
    await settle('/agenda', 3500);
    const row = page.locator(rowSel).nth(r); const title = clean((await row.innerText().catch(() => '')).split('\n')[0] ?? '');
    const before = clean(await page.locator('body').innerText()).length; const u0 = page.url();
    await row.click({ timeout: 8000 }).catch(() => undefined); await sleepMs(2000);
    const dlg = page.locator('[role=dialog], dialog, [data-step-up-dialog], aside').first(); const dtxt = (await dlg.isVisible().catch(() => false)) ? clean(await dlg.innerText()) : '';
    const after = clean(await page.locator('body').innerText()).length;
    const ok = dtxt !== '' || page.url() !== u0 || after !== before;
    (ok ? opened : failed).push(title.slice(0, 40));
    if (r < 3 || !ok) out('      detail page text: ' + clean(await page.locator('main').first().innerText().catch(() => '')).slice(0, 260)); if (r < 3 || !ok) out(`    row ${r + 1}: "${title.slice(0, 60)}" opens=${ok} url-changed=${page.url() !== u0} dialog="${dtxt.slice(0, 120)}" body ${before}->${after}`);
  }
  out(`  AGENDA OPEN: ${opened.length} of ${n0} rows open something; did not: ${failed.length} ${failed.join(' | ')}`);
  // answer one: the first Approve
  await settle('/agenda', 6000); const ap = page.getByRole('button', { name: 'Approve', exact: true }).first();
  const cnt0 = (() => { try { const j = JSON.parse(fy(TREE, ['agenda', '--json']).out) as { sessions: { items: unknown[] }[] }; return j.sessions.reduce((s, x) => s + x.items.length, 0); } catch { return -1; } })();
  if (await ap.isVisible().catch(() => false)) { await ap.click(); await sleepMs(3500); const dq = page.locator('[data-step-up-dialog]'); if (await dq.isVisible().catch(() => false)) { out('  answer needed a passkey window: ' + clean(await dq.innerText()).slice(0, 200)); const bb = dq.getByRole('button', { name: /passkey|continue|confirm/i }).filter({ hasNotText: /cancel/i }).last(); if (await bb.isVisible().catch(() => false)) { await bb.click(); await sleepMs(5000); } } await sleepMs(2500); }
  else out('  NO Approve button visible');
  const j2 = (() => { try { const j = JSON.parse(fy(TREE, ['agenda', '--json']).out) as { sessions: { items: { id: string }[] }[] }; return j.sessions.flatMap(x => x.items.map(y => y.id)); } catch { return []; } })();
  out(`  ANSWER: agenda items by CLI before=${cnt0}, after=${j2.length}; page now says: ${clean(await page.locator('main').first().innerText()).slice(0, 160)}`);
}
// ---- open every board card
{
  await settle('/board', 7000);
  const cardSel = 'main a[href*="/board/"]'; const n1 = await page.locator(cardSel).count(); out('  BOARD cards by selector: ' + n1);
  const hrefs: string[] = await page.evaluate(s => [...document.querySelectorAll(s)].map(a => a.getAttribute('href') ?? ''), cardSel);
  let okc = 0; const bad: string[] = [];
  for (const h of hrefs.slice(0, 30)) { await page.goto('about:blank'); await page.goto(APP + h); await sleepMs(4500); const txt = clean(await page.locator('main, body').first().innerText().catch(() => '')); const good = txt.length > 80 && !/not found|nothing here/i.test(txt.slice(0, 120)); if (good) okc++; else bad.push(h.replace(/^.*\//, '')); if (okc <= 2) out('    card ' + h.replace(/^\/d\/[^/]+/, '') + ': ' + txt.slice(0, 380)); }
  out(`  BOARD OPEN: ${okc} of ${hrefs.length} cards open with text; not: ${bad.join(' ')}`);
  for (const id of ['B1', 'B2', 'C1', 'C2', 'F1', 'F2', 'I1', 'I2', 'I3']) { const y = FYV(['task', 'show', id, '--yaml']).text; out(`  CLI task ${id}: notes/events ${(y.match(/\btext:/g) ?? []).length}; stage ${(y.match(/stage:\s*\w+/) ?? ['?'])[0]}; lane ${(y.match(/lane\w*:\s*\w+/) ?? ['?'])[0]}`); }
}

// ---- U4 rows: lanes, review mark, in-round card, one note, agenda Done tab
{
  const bj = JSON.parse(fy(TREE, ['board', '--project', 'all', '--json']).out) as { tasks: Record<string, unknown>[] };
  out('  CLI board task keys: ' + Object.keys(bj.tasks[0] ?? {}).join(','));
  for (const tk of bj.tasks) { const pick = Object.entries(tk).filter(([k]) => /^(id|laneId|kind|quick|stage|round|review|built|state|assignee|title)/i.test(k)).map(([k, v]) => k + '=' + JSON.stringify(v).slice(0, 50)).join(' '); out('  CLI card: ' + pick); }
  await settle('/board', 7000);
  out('  BOARD lanes line: ' + clean(await page.locator('main').first().innerText()).slice(0, 420));
  const hrefs2: string[] = await page.evaluate(() => [...document.querySelectorAll('main a[href*="/board/"]')].map(a => a.getAttribute('href') ?? ''));
  for (const h of hrefs2.slice(0, 40)) { await page.goto('about:blank'); await page.goto(APP + h); await sleepMs(4500); const txt = clean(await page.locator('main').first().innerText().catch(() => '')); const id = (h.match(/\/board\/(\w+)/) ?? [])[1]; const i = txt.indexOf('Board &'); out('  CARD ' + id + ': "Built, not reviewed"=' + /Built, not reviewed/i.test(txt) + ' ; "not reviewed"=' + /not reviewed/i.test(txt) + ' ; ' + txt.slice(i < 0 ? 0 : i, (i < 0 ? 0 : i) + 330)); }
    for (const tk of bj.tasks) { const id = tk.id as string; await page.goto('about:blank'); await page.goto(route('/board/' + id)); await sleepMs(4000); const txt = clean(await page.locator('body').innerText().catch(() => '')); const i = txt.indexOf('&' + id); const ri = txt.search(/reviewed/i); out('  REVIEWWORD ' + id + ': ' + (ri < 0 ? '(no word "reviewed" anywhere on the page)' : txt.slice(Math.max(0, ri - 60), ri + 60))); out('  DIRECT ' + id + ' (CLI lane ' + String(tk.laneId) + '): "Built, not reviewed"=' + /Built, not reviewed/i.test(txt) + ' "not reviewed"=' + /not reviewed/i.test(txt) + ' | ' + txt.slice(i < 0 ? 0 : i, (i < 0 ? 0 : i) + 200) + ' || badges: ' + JSON.stringify(tk.badges ?? null).slice(0, 120)); }
  const nid = (bj.tasks[0]?.id as string) ?? 'B1'; out('  note under U4 on ' + nid + ': ' + FYV(['task', 'note', nid, 'a made-up note written under U4']).text.slice(0, 120));
  await page.goto('about:blank'); await page.goto(route('/board/' + nid)); await sleepMs(5000); const nt = clean(await page.locator('main').first().innerText().catch(() => '')); out('  note on the card page: ' + nt.includes('a made-up note written under U4'));
  await settle('/agenda', 6000); { const tb = page.getByRole('tab', { name: /^Done/ }).or(page.getByRole('button', { name: /^Done/ })).or(page.getByText('Done', { exact: true })).first(); if (await tb.isVisible().catch(() => false)) { await tb.click(); await sleepMs(3000); } out('  AGENDA Done tab: ' + clean(await page.locator('main').first().innerText().catch(() => '')).slice(0, 900)); }
  await page.screenshot({ path: join(U, 'w90-board-' + W + '.png') });
}
await census('board', '/board', 1500);
await census('usage', '/insights', 500);
await census('projects', '/projects', 600);
{ await settle('/settings/warden/warden', 6000); const wfull = clean(await page.locator('body').innerText().catch(() => '')); const wi = Math.max(0, wfull.search(/stuck|quiet ferret|stops/i) - 250); const wt = wfull.slice(wi); out('  WARDEN PAGE (' + W + '): ' + wt.slice(0, 700)); out('  WARDEN PAGE words: stuck=' + /stuck/i.test(wt) + ' quiet=' + /quiet/i.test(wt) + ' stops=' + /stop/i.test(wt) + ' jev=' + /jev/i.test(wt)); await page.screenshot({ path: join(U, 'w90-warden-' + W + '.png') }); }

await browser.close(); child.kill('SIGTERM');
out('W70 DONE');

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


const clean2 = (s: string): string => s.replace(/\s+/g, ' ').trim();
const bodyText = async (): Promise<string> => clean2(await page.locator('body').innerText().catch(() => ''));
const hardStop = async (): Promise<void> => { const wp = Number(readFileSync(join(U, 'daemon.pid'), 'utf8').trim()); let kids = ''; try { kids = readFileSync(`/proc/${wp}/task/${wp}/children`, 'utf8').trim(); } catch { /* none */ } const kid = Number(kids.split(/\s+/)[0] ?? ''); out('  hard stop: wrapper ' + wp + ' fyd child ' + kid); if (kid > 0) process.kill(kid, 'SIGKILL'); for (let i = 0; i < 100; i++) { try { process.kill(kid, 0); } catch { break; } await sleep(200); } await sleep(1500); };
const stops = (): string => FYV(['warden', 'stops']).text;
out('=== c) TWO FERRETS. First: the home as restored (the stop line of merissa).');
out('  fy warden stops: ' + stops().slice(0, 400));
out('  fy new --help: ' + FYV(['new', '--help']).text.slice(0, 900));
out('  fy agenda add --help: ' + FYV(['agenda', 'add', '--help']).text.slice(0, 700));
out('  fy status (head): ' + FYV(['status']).text.slice(0, 500));
const rt = (FYV(['status']).text.match(/runtime=(\S+)/) ?? [])[1] ?? 'benchmade';
const mk = FYV(['new', '--runtime', rt, '--name', 'Second Stopper', 'wait for the owner']); out('  fy new rc=' + mk.code + ': ' + mk.text.slice(0, 500));
let sid = (mk.text.match(/\b([a-z0-9]{8}-[a-f0-9]{8})\b/) ?? [])[1] ?? '';
{ const ls = await call('GET', '/v1/sessions'); const raw = JSON.stringify(ls.json ?? {}); out('  sessions (head): ' + raw.slice(0, 500)); const arr = ((ls.json as { sessions?: unknown[] })?.sessions ?? (Array.isArray(ls.json) ? ls.json : [])) as Array<Record<string, unknown>>; const running = arr.filter(s => /working|running/i.test(String(s.state ?? s.status ?? s.phase ?? ''))); out('  running ferrets: ' + running.map(s => String(s.sessionId ?? s.id) + '/' + String(s.name ?? '') ).join(' ')); const pick = running.find(s => String(s.sessionId ?? s.id) !== sid && !/merissa/i.test(String(s.name ?? ''))); if (pick) { sid = String(pick.sessionId ?? pick.id); out('  second = a RUNNING ferret: ' + sid + ' ' + String(pick.name ?? '')); } else out('  no other running ferret: second stays ' + sid); }
out('  second ferret id: ' + sid);
await sleep(8000);
const aa = FYV(['agenda', 'add', '--session', sid, '--title', 'Second stopper question', '--premise', 'a made-up second ferret asks something', '--context', 'made-up facts for the stop walk', '--ask', 'Please decide what happens with the second stopper (made up)']); out('  agenda add: rc=' + aa.code + ' ' + aa.text.slice(0, 400));
const aa2 = aa; if (aa.code !== 0) out('  agenda add (other order): rc=' + aa2.code + ' ' + aa2.text.slice(0, 400));
out('  second ferret status: ' + FYV(['status', sid]).text.slice(0, 700));
out('  agenda of the second: ' + FYV(['agenda', '--json']).text.slice(0, 600));
out('=== the computer restarts (daemon killed hard, ferrets left running), then starts again');
await hardStop(); await sleep(3000); up = await startDaemon('d2', TREE); out('  daemon ready=' + up.ready); if (!up.ready) process.exit(2);
await sleep(40000);
out('  fy warden stops after the restart: ' + stops().slice(0, 900));
out('  status: ' + FYV(['status']).text.slice(0, 700));
await settle('/agenda', 7000); { const t = await bodyText(); out('  page: stop row there = ' + t.includes('A stop needs you') + '; ' + (t.match(/Requests \d+/) ?? ['?'])[0]); }
out('=== resume ONLY merissa; watch 2 min');
const msid = (stops().match(/warden:died:([a-z0-9]+-[a-f0-9]+):/) ?? [])[1] ?? '';
const sj = FYV(['warden', 'stops', '--json']).text; const keys = [...sj.matchAll(/warden:died:([a-z0-9]+-[a-f0-9]+):/g)].map(m => m[1]); out('  stop keys (session ids): ' + keys.join(' ') + '; second=' + sid);
const mer = keys.find(k => k !== sid) ?? ''; out('  resuming merissa: ' + mer); const rr = FYV(['resume', mer]); out('  fy resume: rc=' + rr.code + ' ' + rr.text.slice(0, 200));
const t0 = Date.now(); for (let k = 0; k < 24; k++) { await sleep(5000); const s2 = stops(); const sec = Math.round((Date.now() - t0) / 1000); out('  +' + sec + ' s lines: ' + (s2.match(/^\d+\./gm) ?? []).length + ' | ' + s2.replace(/\s+/g, ' ').slice(0, 260)); if (!/merissa/i.test(s2)) { out('  MERISSA LINE GONE at +' + sec + ' s'); break; } }
out('  fy warden stops after: ' + stops().slice(0, 700));
await settle('/agenda', 7000); { const t = await bodyText(); const i = t.indexOf('A stop needs you'); out('  page: stop row there = ' + (i >= 0) + '; ' + (t.match(/Requests \d+/) ?? ['?'])[0] + '; row text: ' + (i >= 0 ? t.slice(i, i + 300) : '-')); }
out('=== second ferret NOT resumed: press the panel Done, restart, still gone');
{ const r = page.locator('li, article, [role=listitem], div').filter({ hasText: /A stop needs you/ }).last(); const op = r.getByRole('button', { name: /^Open/ }).first(); if (await op.isVisible().catch(() => false)) { await op.click().catch(() => undefined); await sleep(3500); const d = page.locator('text=What I need from you').locator('xpath=ancestor::*[position()<=3]').getByRole('button', { name: /^(Mark as done|Done)$/ }).last(); const t1 = await bodyText(); const wi = t1.indexOf('What I need from you'); out('  PANEL words: ' + t1.slice(wi, wi + 330)); if (await d.isVisible().catch(() => false)) { await d.click().catch(() => undefined); await sleep(3500); out('  Done pressed'); } else out('  no Done button visible'); } else out('  no Open button (row not there)'); }
await settle('/agenda', 6000); { const t = await bodyText(); out('  after Done: row there = ' + t.includes('A stop needs you') + '; ' + (t.match(/Requests \d+/) ?? ['?'])[0]); out('  fy warden stops: ' + stops().slice(0, 500)); }
await stopDaemon('SIGTERM'); await sleep(2500); up = await startDaemon('d3', TREE); out('  restarted, ready=' + up.ready); await sleep(40000);
await settle('/agenda', 7000); { const t = await bodyText(); out('  after restart: row there = ' + t.includes('A stop needs you') + '; ' + (t.match(/Requests \d+/) ?? ['?'])[0]); out('  fy warden stops: ' + stops().slice(0, 500)); }
await browser.close(); child.kill('SIGTERM'); await stopDaemon('SIGTERM').catch(() => undefined);
out('W98 DONE');

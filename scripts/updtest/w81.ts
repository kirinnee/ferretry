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
const scrub = async (): Promise<void> => { await page.evaluate(() => { const run = (): void => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const nodes: Text[] = []; while (w.nextNode()) nodes.push(w.currentNode as Text); for (const n of nodes) { const v = n.nodeValue ?? ''; const r = v.replace(/ip-\d+-\d+-\d+-\d+/g, 'kitchen-computer').replace(/\/home\/[^\s]*/g, '/home/example/ferretry/config'); if (r !== v) n.nodeValue = r; } for (const e of Array.from(document.body.querySelectorAll('*'))) { if (e.children.length === 0) { const v = e.textContent ?? ''; if (/\/home\/|ip-\d+-\d+/.test(v)) e.textContent = v.replace(/ip-\d+-\d+-\d+-\d+/g, 'kitchen-computer').replace(/\/home\/[^\s]*/g, '/home/example/ferretry/config/warden.yaml'); } for (const at of ['title', 'aria-label', 'value', 'data-path', 'data-copy']) { const v = e.getAttribute(at); if (v && /\/home\/|ip-\d+-\d+/.test(v)) e.setAttribute(at, v.replace(/ip-\d+-\d+-\d+-\d+/g, 'kitchen-computer').replace(/\/home\/[^\s]*/g, '/home/example/ferretry/config/warden.yaml')); } } }; run(); const g = window as unknown as { __scr?: number }; if (!g.__scr) g.__scr = window.setInterval(run, 30); }); await new Promise(r => setTimeout(r, 400)); };
out('=== Jev ON by CARD in the browser');
const waitingN = (): string => (FYV(['config', 'status']).text.match(/\d+ waiting for confirmation/) ?? ['?'])[0];
const wlayers = async (): Promise<string> => { const r = (await call('GET', '/v1/warden/status')).json as { config?: { layers?: unknown } }; return JSON.stringify(r?.config?.layers); };
out('  secret set: ' + FYV(['secret', 'set', 'JEV_API_KEY'], 'sk-example-not-a-key\n').text.slice(0, 80));
out('  BEFORE: layers ' + await wlayers() + '; ' + waitingN());
writeFileSync(join(HOME, 'config', 'warden.yaml'), 'jev:\n  key: ${secret:JEV_API_KEY}\ndecisionApi:\n  enabled: true\nlayers:\n  jev: true\n  llm: false\ncaps:\n  jevUsdPerDay: 0.5\n');
await sleepMs(6000);
out('  HELD: layers ' + await wlayers() + '; ' + waitingN() + '; terminal says: ' + FYV(['config', 'confirm']).text.slice(0, 700));
const seen: string[] = [];
for (const p of ['/', '/settings/warden/warden', '/settings/machine/machine', '/settings/updates/updates', '/agenda', '/insights/system']) {
  await settle(p, 6000); const txt = clean(await page.locator('body').innerText().catch(() => ''));
  const m = txt.search(/waits? for your confirmation|waiting for (your )?confirmation|held for you|needs your yes|Jev \(TypeSafe/i);
  const btns: string[] = await page.evaluate(() => [...document.querySelectorAll('button,[role=button],a')].map(b => (b.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(s => /confirm|allow|approve|discard|yes|apply|review/i.test(s)).slice(0, 8));
  out(`  page ${p}: held-words at ${m}; ${m >= 0 ? txt.slice(Math.max(0, m - 120), m + 700) : '(none)'} | buttons: ${JSON.stringify(btns)}`);
  if (m >= 0) seen.push(p);
  await page.screenshot({ path: join(U, 'w81-' + p.replace(/\W+/g, '_') + '-' + W + '.png') });
}
{ await settle('/settings/warden/warden', 7000); out('  WARDEN PAGE text: ' + clean(await page.locator('body').innerText().catch(() => '')).slice(0, 2200)); const allb: string[] = await page.evaluate(() => [...document.querySelectorAll('button,[role=button],[role=switch],[role=checkbox]')].map(b => (b.getAttribute('aria-label') ?? '') + '|' + (b.textContent ?? '').replace(/\s+/g, ' ').trim()).slice(0, 60)); out('  WARDEN PAGE controls: ' + JSON.stringify(allb)); await page.screenshot({ path: join(U, 'w81-warden-card-' + W + '.png'), fullPage: true }); }
{ const fl = page.getByRole('link', { name: /Files/ }).or(page.getByRole('button', { name: /^Files/ })).first(); if (await fl.isVisible().catch(() => false)) { await fl.click(); await sleepMs(6000); out('  FILES page url: ' + page.url().replace(/^https?:\/\/[^/]+/, '')); out('  FILES page text: ' + clean(await page.locator('body').innerText().catch(() => '')).slice(0, 1800)); const fb: string[] = await page.evaluate(() => [...document.querySelectorAll('button,[role=button],a')].map(b => (b.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(s => s.length > 0).slice(0, 50)); out('  FILES page controls: ' + JSON.stringify(fb)); await page.screenshot({ path: join(U, 'w81-files-' + W + '.png'), fullPage: true });
    await scrub(); await page.screenshot({ path: join(U, 'pic-files-before-' + W + '.png'), fullPage: false, mask: [page.locator('text=/home/kirin/'), page.locator('text=/updtest/')], maskColor: '#d9d4e6' });
    const yes = page.getByRole('button', { name: /(Allow|Confirm|Yes|Apply|Approve|Keep|Turn on|Let)/i }).first();
    if (await yes.isVisible().catch(() => false)) { out('  pressing: ' + (await yes.innerText()).replace(/\s+/g, ' ')); await yes.click(); await sleepMs(3500); const dq = page.locator('[data-step-up-dialog]'); if (await dq.isVisible().catch(() => false)) { out('  passkey window: ' + clean(await dq.innerText()).slice(0, 200)); const bb = dq.getByRole('button', { name: /add a passkey|use passkey|continue/i }).first(); if (await bb.isVisible().catch(() => false)) { await bb.click(); await sleepMs(5000); } const dq2 = page.locator('[data-step-up-dialog]'); if (await dq2.isVisible().catch(() => false)) { out('  second passkey window: ' + clean(await dq2.innerText()).slice(0, 160)); const b2 = dq2.getByRole('button', { name: /use passkey|confirm|continue/i }).first(); if (await b2.isVisible().catch(() => false)) { await b2.click(); await sleepMs(5000); } } } await sleepMs(3000); await sleepMs(1500); await scrub(); await sleepMs(300); await scrub(); await page.screenshot({ path: join(U, 'pic-files-after-' + W + '.png'), fullPage: false, mask: [page.locator('text=/home/kirin/'), page.locator('text=/updtest/')], maskColor: '#d9d4e6' }); out('  Files page after the yes: ' + clean(await page.locator('body').innerText().catch(() => '')).slice(0, 500)); out('  terminal after: layers ' + await wlayers() + '; ' + waitingN() + '; ' + FYV(['config', 'status']).text.slice(0, 200)); } else out('  no yes button on the Files page'); } else out('  no Files link'); }

out('  pages that show the held change: ' + JSON.stringify(seen));
if (false as boolean) {
  await settle(seen[0], 5000);
  const b = page.getByRole('button', { name: /(Allow|Confirm|Yes|Apply|Approve|Keep|Turn on|Save|Let)/i }).first();
  if (await b.isVisible().catch(() => false)) { out('  pressing: ' + (await b.innerText()).replace(/\s+/g, ' ')); await b.click(); await sleepMs(3500);
    const dq = page.locator('[data-step-up-dialog]'); if (await dq.isVisible().catch(() => false)) { out('  passkey window: ' + clean(await dq.innerText()).slice(0, 200)); const bb = dq.getByRole('button', { name: /add a passkey|use passkey|continue/i }).first(); if (await bb.isVisible().catch(() => false)) { await bb.click(); await sleepMs(5000); } }
    await sleepMs(3000);
  } else out('  no yes button found on ' + seen[0]);
}
out('  AFTER the card yes: layers ' + await wlayers() + '; ' + waitingN() + '; page now: ' + clean(await page.locator('main').first().innerText().catch(() => '')).slice(0, 300));
await browser.close(); child.kill('SIGTERM');
out('W81 DONE');

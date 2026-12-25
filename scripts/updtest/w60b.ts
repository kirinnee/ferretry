import { execSync } from "node:child_process";
import { execSync } from "node:child_process";
// PR 4804 walk (rows 1-8 by command). Made-up sign-ins only; the company is company.ts in this network space.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HOME, USER_HOME, PROJ, U, call, fy, prepWorld, run, say, sleep, startDaemon, stopDaemon, envFor } from './lib.ts';

const TREE = process.env.UT_TREE_KEY as string;
const out = (s: string): void => console.log(s);
const LOG = join(U, 'company.log');
const lines = (): string[] => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter(l => l !== '') : []);
const count = (): { claude: number; codex: number; other: number; auth: string } => {
  const l = lines();
  const claude = l.filter(x => x.includes(' GET /api/oauth/usage ')).length;
  const codex = l.filter(x => x.includes(' GET /backend-api/wham/usage ')).length;
  return { claude, codex, other: l.length - claude - codex, auth: `${l.filter(x => x.includes('authorization=yes')).length}/${l.length} with an Authorization header` };
};
let last = count();
const delta = (label: string): string => { const c = count(); const d = `${label}: server saw claude-usage +${c.claude - last.claude}, codex-usage +${c.codex - last.codex}, other +${c.other - last.other} (total ${c.claude}/${c.codex}/${c.other}; ${c.auth})`; last = c; return d; };
const setNum = (five: number, seven: number, cx: number, resetMin = 180): void => { writeFileSync(join(U, 'company.num'), `${five}:${seven}:${cx}`); writeFileSync(join(U, 'company.reset'), String(resetMin)); };
const mode = (m: string): void => writeFileSync(join(U, 'company.mode'), m);
const fyOut = (args: string[]): string => { const r = fy(TREE, args); return `rc=${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').trim().slice(0, 700)}`; };
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 12);
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const claudeFile = join(USER_HOME, '.claude', '.credentials.json');
const codexFile = join(USER_HOME, '.codex', 'auth.json');
const writeClaude = (expiresAt: number): void => { mkdirSync(join(USER_HOME, '.claude'), { recursive: true, mode: 0o700 }); writeFileSync(claudeFile, JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-access', refreshToken: 'made-up-refresh', expiresAt } }), { mode: 0o600 }); chmodSync(claudeFile, 0o600); };
const writeCodex = (): void => { mkdirSync(join(USER_HOME, '.codex'), { recursive: true, mode: 0o700 }); writeFileSync(codexFile, JSON.stringify({ tokens: { access_token: `x.${b64({ exp: Math.floor(Date.now() / 1000) + 8 * 3600 })}.x`, refresh_token: 'made-up', account_id: 'made-up' } }), { mode: 0o600 }); chmodSync(codexFile, 0o600); };
const loginDir = join(HOME, 'config', 'logins');
const writeLogin = (id: string, harness: string): void => { mkdirSync(loginDir, { recursive: true }); writeFileSync(join(loginDir, `${id}.yaml`), `harness: ${harness}\nstore: host\n`); };
const logins = async (): Promise<string> => { const r = await call('GET', '/v1/logins'); const arr = (r.json?.logins ?? r.json ?? []) as any[]; return Array.isArray(arr) ? arr.map(l => `${l.id}: ${JSON.stringify(l.status ?? {}).slice(0, 200)} usage=${JSON.stringify(l.usage ?? l.quota ?? l.checkNow ?? '').slice(0, 200)}`).join('\n    ') : r.text.slice(0, 500); };

prepWorld();
import { spawn } from 'node:child_process';
const { chromium } = await import('playwright-core');
const APP = 'https://ferretry-v5.pages.dev';
const FYV = (args: string[], input?: string): { code: number; text: string } => { const r = fy(TREE, args, input); return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() }; };
const step = (label: string, args: string[], max = 400, input?: string): string => { const r = FYV(args, input); out(`  ${label}: rc=${r.code} ${r.text.slice(0, max)}`); return r.text; };
const up = await startDaemon('k1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
step('secret set', ['secret', 'set', 'CC_MADE_UP_KEY'], 200, 'sk-example-not-a-key\n');
const OLD = 'https://old.example.test'; const NEW = 'https://new.example.test';
step('login add kx', ['login', 'add', 'claude-code', '--id', 'kx', '--preset', 'custom-gateway', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=${OLD}`], 400);
out('  the login file: ' + readFileSync(join(HOME, 'config', 'logins', 'kx.yaml'), 'utf8').replace(/\n/g, ' ⏎ ').slice(0, 500));
// the app, served at its real address
const rootD = U; const portFile = join(rootD, 'site-port.txt'); const childTest = join(rootD, 'site-child.test.ts');
writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + TREE + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(2_400_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(2_000_000); });\n");
const child = spawn('bash', ['-c', `cd /home/kirin/updtest/wt-${TREE} && direnv exec . bun test --timeout 2300000 ${childTest} > ${rootD}/site-child.log 2>&1`], { stdio: 'ignore' });
for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
if (!existsSync(portFile)) { out('SITE BUILD FAILED'); process.exit(3); }
const local = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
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
const loginUrl = `${APP}/d/${encodeURIComponent(daemonId)}/settings/logins/logins#machines/${encodeURIComponent(daemonId)}/sign-ins/kx`;
await page.goto(loginUrl); await sleep(9000); { const nn = page.getByRole('button', { name: 'Not now' }); if (await nn.isVisible().catch(() => false)) { await nn.click(); await sleep(1500); } } { const body = clean(await page.locator('body').innerText()); const i = Math.max(0, body.search(/Custom gateway|\bkx\b/)); out('  [login page] around kx: ' + body.slice(Math.max(0, i - 300), i + 1800)); const ctl = await page.evaluate(() => [...document.querySelectorAll('button,input,textarea,select,[role=switch],[role=checkbox]')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => { const h = e as HTMLInputElement; return `${e.tagName.toLowerCase()}[${h.type ?? ''}]:${(h.innerText || h.getAttribute('aria-label') || h.name || h.placeholder || h.id || '').toString().replace(/\s+/g, ' ').slice(0, 50)}${h.tagName === 'INPUT' ? '=' + h.value.slice(0, 50) : ''}`; })); out('      controls: ' + ctl.slice(0, 80).join(' | ')); }
await page.screenshot({ path: join(U, 'w60-login-' + W + '.png') });
const ctls = async (label: string): Promise<void> => { const body = clean(await page.locator('body').innerText()); const i = Math.max(0, body.search(/Custom gateway/)); out('  [' + label + '] text: ' + body.slice(i, i + 1500)); const ctl = await page.evaluate(() => [...document.querySelectorAll('button,input,textarea,select,[role=switch],[role=checkbox],dialog,[role=dialog]')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => { const h = e as HTMLInputElement; return `${e.tagName.toLowerCase()}[${h.type ?? ''}]:${(h.innerText || h.getAttribute('aria-label') || h.name || h.placeholder || h.id || '').toString().replace(/\\s+/g, ' ').slice(0, 40)}${h.tagName === 'INPUT' || h.tagName === 'TEXTAREA' ? '=' + h.value.slice(0, 60) : ''}`; })); out('      controls: ' + ctl.filter(x => !/^button\\[button\\]:(Find|Collapse|Mine|All|Agents|Ferret list)/.test(x)).slice(0, 60).join(' | ')); };
await page.getByRole('button', { name: 'Edit variables' }).click(); await sleep(2500); await ctls('after Edit variables');
await page.screenshot({ path: join(U, 'w60-edit-' + W + '.png') });
const addr = page.locator('input').filter({ has: page.locator('xpath=self::*') }).first(); void addr;
const urlInput = page.locator('input[type=text], input:not([type])').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)); out('  text inputs values: ' + JSON.stringify(await urlInput));
out(`  asserted so far: ${asserted}; config status: ${FYV(['config', 'status']).text.slice(0, 300)}`);
await browser.close(); child.kill('SIGTERM'); void auth;
out('W60 EXPLORE DONE');

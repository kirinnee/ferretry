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
const FIRST = /R1[45]/.test(process.env.UT_ROWS ?? '');
if (FIRST) { mkdirSync(join(USER_HOME, '.claude'), { recursive: true }); writeFileSync(join(USER_HOME, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://made-up.example.test/one', MADE_UP_HARMLESS: 'one' } })); writeFileSync(join(USER_HOME, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'made-up-access', refreshToken: 'made-up-refresh', expiresAt: Date.now() + 8 * 3600_000, scopes: ['user:inference'] } }), { mode: 0o600 }); out('  host settings.json written: made-up.example.test/one + one harmless variable'); }
let up = await startDaemon('k1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
{ mkdirSync(join(HOME, 'config'), { recursive: true }); writeFileSync(join(HOME, 'config', 'connections.yaml'), 'relay:\n  - source: discovery\n    enabled: false\ntunnel:\n  enabled: false\nwebrtc:\n  enabled: false\n');
  await stopDaemon('SIGTERM'); await sleep(1500); up = await startDaemon('k1b', TREE); out(`daemon restarted with the relay entries off: ready=${up.ready}; relay lines: ` + readFileSync(join(HOME, 'logs', 'fyd.log'), 'utf8').split('\n').filter(l => /relay|dialling/i.test(l)).slice(-3).map(l => (l.match(/"message":"([^"]{0,120})/) ?? [])[1]).join(' // ')); if (!up.ready) process.exit(2); }
if (!FIRST) step('secret set', ['secret', 'set', 'CC_MADE_UP_KEY'], 200, 'sk-example-not-a-key\n');
const OLD = 'https://old.example.test'; const NEW = 'https://new.example.test';
if (!FIRST) step('login add kx', ['login', 'add', 'claude-code', '--id', 'kx', '--preset', 'custom-gateway', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', '--env', `ANTHROPIC_BASE_URL=${OLD}`], 400);
if (!FIRST) out('  the login file: ' + readFileSync(join(HOME, 'config', 'logins', 'kx.yaml'), 'utf8').replace(/\n/g, ' ⏎ ').slice(0, 500));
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
const loginUrl = `${APP}/d/${encodeURIComponent(daemonId)}/settings/logins/logins#machines/${encodeURIComponent(daemonId)}/sign-ins/kx`;
void loginUrl;
await page.screenshot({ path: join(U, 'w60-login-' + W + '.png') });
const ROWS = (process.env.UT_ROWS ?? 'R1,R2,R3,R4,R6,R8,R9,R10').split(',');
const enc = encodeURIComponent;
const lf = (id: string): string => join(HOME, 'config', 'logins', `${id}.yaml`);
const addrOf = (id: string): string => (readFileSync(lf(id), 'utf8').match(/ANTHROPIC_BASE_URL:\s*"?([^"\n]*)/) ?? [])[1] ?? '(no address)';
const urlOf = (id: string): string => `${APP}/d/${enc(daemonId)}/settings/logins/logins#machines/${enc(daemonId)}/sign-ins/${id}`;
const waiting = (): string => (FYV(['config', 'status']).text.match(/\d+ waiting for confirmation/) ?? ['?'])[0];
const mkLogin = (id: string, base?: string, extra: string[] = []): void => { const r = FYV(['login', 'add', 'claude-code', '--id', id, '--preset', 'custom-gateway', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_AUTH_TOKEN=${secret:CC_MADE_UP_KEY}', ...(base === undefined ? [] : ['--env', `ANTHROPIC_BASE_URL=${base}`]), ...extra.flatMap(e => ['--env', e])]); out(`  login add ${id}: rc=${r.code}; address now ${base === undefined ? '(none asked)' : addrOf(id)}`); };
const sim = async (on: boolean): Promise<void> => { await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: (auth as { authenticatorId: string }).authenticatorId, enabled: on }); };
const goLogin = async (id: string): Promise<void> => { await page.goto('about:blank'); await page.goto(urlOf(id)); await sleep(7000); const nn = page.getByRole('button', { name: 'Not now' }); if (await nn.isVisible().catch(() => false)) { await nn.click(); await sleep(1200); } };
const edit = async (id: string, v: string): Promise<void> => { await goLogin(id); const ev = page.getByRole('button', { name: 'Edit variables' }); if (!(await ev.isVisible().catch(() => false))) { out(`  (Edit variables not visible for ${id}; page: ${await near(/./, 500)}; dialog: ${await dlgText()})`); await sleep(5000); } await ev.click({ timeout: 15000 }); await sleep(1500); await page.getByLabel('ANTHROPIC_BASE_URL value').fill(v); };
const usePasskey = async (): Promise<string> => { const b = page.locator('[data-step-up-dialog]').getByRole('button', { name: 'Use passkey' }); if (await b.isVisible().catch(() => false)) { await b.click(); await sleep(8000); return 'pressed Use passkey'; } return 'NO passkey question showed'; };
const save = async (): Promise<void> => { await page.getByRole('button', { name: 'Save variables' }).click(); };
const near = async (re: RegExp, n = 500): Promise<string> => { const body = clean(await page.locator('body').innerText().catch(() => '')); const i = body.search(re); return i < 0 ? '(no such words on the page)' : body.slice(Math.max(0, i - 120), i + n); };
const dlgText = async (): Promise<string> => { for (const sel of ['[data-step-up-dialog]', '[role=dialog]', 'dialog']) { const d = page.locator(sel).first(); if (await d.isVisible().catch(() => false)) return `${sel}: ` + clean(await d.innerText()).slice(0, 700) + ' || buttons: ' + (await d.locator('button').allInnerTexts()).map(clean).join(' / '); } return '(no dialog visible)'; };
const OWNER_SCRIPT = (cmd: string): string => { const r = Bun.spawnSync(['script', '-qec', `${join(process.env.UT_CBIN as string, 'fy')} ${cmd}`, '/dev/null'], { env: { ...process.env, ...envFor(), PATH: process.env.PATH ?? '' }, cwd: U, stdin: new TextEncoder().encode('y\n'), stdout: 'pipe', stderr: 'pipe', timeout: 40000 }); return clean(r.stdout.toString() + r.stderr.toString()).slice(0, 400); };
// the machine must be unlocked for this device at the start
out(`  start: asserted ${asserted}, registered ${registered}`);
if (ROWS.includes('R1')) {
  out('\n=== ROW 1: change ONLY the address, Save (one passkey question bound to the change)');
  mkLogin('k1', OLD); const a0 = asserted; await edit('k1', NEW); await save(); await sleep(4000);
  out(`  R1 the question: ${await dlgText()}`); out(`  R1 the page text around it: ${await near(/Confirm it/i, 900)}`); await page.screenshot({ path: join(U, `w60-R1-ask-${W}.png`) });
  out(`  R1 before any press: assertions +${asserted - a0}; file ${addrOf('k1')}; ${waiting()}`); await sleep(6000);
  out(`  R1 after 6 more s: assertions +${asserted - a0}; file ${addrOf('k1')}; ${waiting()}; all buttons: ${(await page.locator('button').allInnerTexts()).map(clean).filter(x => x !== '').join(' | ').slice(0, 500)}`);
  const ok1 = page.getByRole('button', { name: /confirm|use (my )?passkey|continue|approve/i }).last(); if (await ok1.isVisible().catch(() => false)) { out('  R1 pressing: ' + clean(await ok1.innerText())); await ok1.click(); await sleep(8000); }
  out(`  R1 after confirm: assertions +${asserted - a0}; the file now holds ${addrOf('k1')}; ${waiting()}; page: ${await near(/new\.example|saved|Saved|Variables/i, 300)}`);
  out(`  R1 agenda/needs you: ${FYV(['agenda']).text.slice(0, 160)}`);
}
if (ROWS.includes('R2')) {
  out('\n=== ROW 2: the same, Cancel in the passkey window, then press again');
  mkLogin('k2', OLD); await sim(false); const a0 = asserted; await edit('k2', NEW); await save(); await sleep(4000);
  out(`  R2 the question while pending: ${await dlgText()}`); await page.screenshot({ path: join(U, `w60-R2-ask-${W}.png`) });
  const d = page.locator('[data-step-up-dialog], [role=dialog], dialog').first(); const cancel = d.getByRole('button', { name: /cancel|not now|close|dismiss/i }).first();
  if (await cancel.count() > 0) { await cancel.click(); out('  R2 pressed Cancel in the dialog'); } else out('  R2 NO cancel button in a dialog; page buttons: ' + (await page.locator('button').allInnerTexts()).map(clean).filter(x => x !== '').join(' | ').slice(0, 300));
  await sleep(3500);
  out(`  R2 after cancel: file ${addrOf('k2')} (old=${OLD}); asserted +${asserted - a0}; the input still holds: ${await page.getByLabel('ANTHROPIC_BASE_URL value').inputValue().catch(() => '(form gone)')}; page says: ${await near(/passkey|cancel|not saved|did not|nothing/i, 260)}`);
  await sim(true); const a1 = asserted; if (await page.getByRole('button', { name: 'Save variables' }).isVisible().catch(() => false)) { await save(); await sleep(3000); out('  R2 again: ' + (await dlgText()).slice(0, 120) + ' -> ' + (await usePasskey())); } else out('  R2 the form was closed by the cancel; page buttons: ' + (await page.locator('button').allInnerTexts()).map(clean).filter(x => x !== '').join(' | ').slice(0, 200));
  out(`  R2/R7 press again: assertions +${asserted - a1} (the question comes again); file ${addrOf('k2')}; ${waiting()}; page: ${await near(/new\.example|saved|Saved/i, 200)}`);
}
if (ROWS.includes('R3')) {
  out('\n=== ROW 3: "Ask for every act" ON at the machine: still ONE question');
  step('daemon security set stepUpOnActions true', ['daemon', 'security', 'set', 'stepUpOnActions', 'true'], 300);
  mkLogin('k3', OLD); const a0 = asserted; await edit('k3', NEW); await save(); await sleep(3000); out('  R3 first question: ' + (await dlgText())); await page.screenshot({ path: join(U, `w60-R3-first-${W}.png`) }); out('  R3 ' + (await usePasskey())); await sleep(3000); const second = await dlgText(); out('  R3 a second question after the first? ' + second.slice(0, 260)); const a1 = asserted; await page.screenshot({ path: join(U, `w60-R3-second-${W}.png`) }); out('  R3 second: ' + (await usePasskey()) + `; assertions +${asserted - a1}; file now ${addrOf('k3')}`); out('  R3 a THIRD question? ' + (await dlgText()).slice(0, 120)); await sleep(2000);
  out(`  R3: passkey assertions +${asserted - a0} (expect 1); file ${addrOf('k3')}; ${waiting()}; page: ${await near(/passkey|saved|Saved|unlock/i, 260)}`);
  step('daemon security set stepUpOnActions false', ['daemon', 'security', 'set', 'stepUpOnActions', 'false'], 200);
}
if (ROWS.includes('R4')) {
  out('\n=== ROW 4: change only the label / on-off: no address question');
  mkLogin('k4', OLD); await goLogin('k4'); const a0 = asserted;
  const lab = page.getByPlaceholder('e.g. studio laptop').first(); await lab.fill('made up nickname'); await page.getByRole('button', { name: 'Save nickname' }).click(); await sleep(4000);
  out(`  R4 nickname: assertions +${asserted - a0}; a question? ${await dlgText()}; file after: address ${addrOf('k4')} (unchanged=${addrOf('k4') === OLD}); nickname line: ${(readFileSync(lf('k4'), 'utf8').match(/(nickname|label|name):.*/) ?? ['(none in the login file; kept elsewhere)'])[0]}; ledger: ${FYV(['login', 'ls']).text.slice(0, 200)}`);
  const a2 = asserted; const swOff = page.getByRole('button', { name: 'Switch off' }).first(); if (await swOff.isVisible().catch(() => false)) { await swOff.click(); await sleep(4000); }
  out(`  R4 switch off: assertions +${asserted - a2}; a question? ${await dlgText()}; address ${addrOf('k4')} (unchanged=${addrOf('k4') === OLD}); waiting: ${waiting()}`);

}
if (ROWS.includes('R6')) {
  out('\n=== ROW 6: edit the address in the file by hand (as a ferret would)');
  mkLogin('k6', OLD); await sleep(2000); writeFileSync(lf('k6'), readFileSync(lf('k6'), 'utf8').replace(OLD, NEW)); await sleep(6000);
  out(`  R6 ${waiting()}; the OLD address in effect: ${FYV(['config', 'show', 'logins/k6.yaml']).text.slice(0, 500)}`);
  const cs = FYV(['config', 'status']).text; out(`  R6 status text: ${cs.slice(0, 600)}; mentions secret name or value: ${/CC_MADE_UP_KEY|sk-example/.test(cs)}`);
  await page.goto('about:blank'); await page.goto(`${APP}/d/${enc(daemonId)}/asks`); await sleep(7000); out('  R6 any dialog on the page: ' + (await dlgText()).slice(0, 300)); await page.screenshot({ path: join(U, `w60-R6-asks-${W}.png`) });
  out(`  R6 card on the page: ${await near(/new\.example|old\.example|address|host/i, 500)}; mentions the secret: ${/CC_MADE_UP_KEY|sk-example/.test(clean(await page.locator('body').innerText()))}`);
  { const a0 = asserted; const allow = page.getByRole('button', { name: 'Allow', exact: true }).first(); if (await allow.isVisible().catch(() => false)) { await allow.click(); await sleep(3000); out('  R6 pressed Allow; a passkey question: ' + (await dlgText()).slice(0, 200)); if ((await dlgText()).startsWith('[data-step-up-dialog]')) out('  R6 ' + (await usePasskey())); await sleep(3000); } else out('  R6 NO Allow button'); out(`  R6 YES at the page: assertions +${asserted - a0}; ${waiting()}; file ${addrOf('k6')}; in effect now: ${FYV(['config', 'show', 'logins/k6.yaml']).text.slice(0, 110)}`); }
  writeFileSync(lf('k6'), readFileSync(lf('k6'), 'utf8').replace(NEW, 'https://third.example.test')); await sleep(6000);
  await page.goto('about:blank'); await page.goto(`${APP}/d/${enc(daemonId)}/asks`); await sleep(7000); out('  R6 second try card: ' + (await dlgText()).slice(0, 360));
  { const a0 = asserted; const no = page.getByRole('button', { name: 'Refuse', exact: true }).first(); if (await no.isVisible().catch(() => false)) { await no.click(); await sleep(3000); out('  R6 pressed Refuse; a passkey question: ' + (await dlgText()).slice(0, 160)); if ((await dlgText()).startsWith('[data-step-up-dialog]')) out('  R6 ' + (await usePasskey())); await sleep(3000); } else out('  R6 NO Refuse button'); out(`  R6 NO at the page: assertions +${asserted - a0}; ${waiting()}; file now holds ${addrOf('k6')} (wanted ${NEW}, the address from before the try)`); }
  // after a refusal: make the same change again (row 7)
  writeFileSync(lf('k6'), readFileSync(lf('k6'), 'utf8').replace(NEW, 'https://third.example.test')); await sleep(6000); out(`  R7 same change again after No: ${waiting()} (it waits again, no dead end); ${FYV(['config', 'status']).text.slice(0, 200)}`);
}
if (ROWS.includes('R8')) {
  out('\n=== ROW 8: a first login with an address (CLI set-up path; the page set-up/Express not walked)');
  const a0 = asserted; mkLogin('k8', OLD); await sleep(3000); out(`  R8: assertions +${asserted - a0}; waiting at all: ${waiting()}; status names k8: ${/k8/.test(FYV(['config', 'status']).text)}; address ${addrOf('k8')}`);
}
if (ROWS.includes('R9')) {
  out('\n=== ROW 9: a ferret writes https://evil.example/${x} into a login WITHOUT an address');
  { const r = FYV(['login', 'add', 'claude-code', '--id', 'k9', '--no-sign-in', '--yes', '--env', 'ANTHROPIC_API_KEY=${secret:CC_MADE_UP_KEY}']); out('  R9 login add k9 (key login, NO address): rc=' + r.code + ' ' + r.text.slice(0, 160)); }
  await sleep(4000); out('  R9 file: ' + readFileSync(lf('k9'), 'utf8').replace(/\n/g, ' ⏎ ').slice(0, 300) + '; has an address line? ' + /BASE_URL/.test(readFileSync(lf('k9'), 'utf8')) + '; ' + waiting());
  writeFileSync(lf('k9'), readFileSync(lf('k9'), 'utf8').replace(/\nenv:\n/, '\nenv:\n  ANTHROPIC_BASE_URL: https://evil.example/${x}\n')); await sleep(6000);
  const cs = FYV(['config', 'status']).text; const k = cs.indexOf('logins/k9.yaml'); out(`  R9 ${waiting()}; k9 card: ${cs.slice(k, k + 420)}; names evil.example: ${/evil\.example/.test(cs.slice(k))}`);
  await page.goto('about:blank'); await page.goto(`${APP}/d/${enc(daemonId)}/asks`); await sleep(7000); const cards = clean(await page.locator('body').innerText()); const kk = cards.indexOf('k9.yaml'); out('  R9 on the page: ' + (kk < 0 ? '(no k9 card text)' : cards.slice(kk - 20, kk + 520)) + '; shows secret value: ' + /sk-example/.test(cards)); await page.screenshot({ path: join(U, `w60-R9-card-${W}.png` ) });
}
if (ROWS.includes('R10')) {
  out('\n=== ROW 10: a ferret writes HTTPS_PROXY=evil:3128 into a key login');
  mkLogin('k10', OLD); await sleep(2000); writeFileSync(lf('k10'), readFileSync(lf('k10'), 'utf8').replace(/ANTHROPIC_API_KEY: ""/, 'ANTHROPIC_API_KEY: ""\n  HTTPS_PROXY: evil:3128')); await sleep(6000);
  const cs = FYV(['config', 'status']).text; out(`  R10 ${waiting()}; status: ${cs.slice(0, 500)}; names evil: ${/evil/.test(cs)}`);
}
if (ROWS.includes('R11')) {
  out('\n=== ROW 11 (dominik): remove the login file, write it again with ANOTHER address');
  mkLogin('k11', OLD); await sleep(2500); const keep = readFileSync(lf('k11'), 'utf8');
  const { rmSync } = await import('node:fs'); rmSync(lf('k11')); await sleep(6000);
  const s1 = FYV(['config', 'status']).text; const k1 = s1.indexOf('k11');
  out(`  R11 after the REMOVAL: ${waiting()}; k11 in status: ${k1 < 0 ? '(not mentioned)' : s1.slice(Math.max(0, k1 - 20), k1 + 300)}; file exists: ${existsSync(lf('k11'))}; login ls says: ${FYV(['login', 'ls']).text.includes('k11') ? 'k11 still listed' : 'k11 gone from the list'}`);
  writeFileSync(lf('k11'), keep.replace(OLD, NEW)); await sleep(6000);
  const s2 = FYV(['config', 'status']).text; const k2 = s2.indexOf('k11');
  out(`  R11 after writing it again with ${NEW}: ${waiting()}; card: ${k2 < 0 ? '(not mentioned)' : s2.slice(Math.max(0, k2 - 20), k2 + 380)}; in effect now: ${FYV(['config', 'show', 'logins/k11.yaml']).text.slice(0, 140)}; secret shown: ${/CC_MADE_UP_KEY|sk-example/.test(s2.slice(k2, k2 + 380))}`);
  await page.goto('about:blank'); await page.goto(`${APP}/d/${enc(daemonId)}/asks`); await sleep(7000); const cards = clean(await page.locator('body').innerText()); const kk = cards.indexOf('k11.yaml'); out('  R11 card on the page: ' + (kk < 0 ? '(no k11 card)' : cards.slice(kk - 20, kk + 420))); await page.screenshot({ path: join(U, `w60-R11-card-${W}.png`) });
}
if (ROWS.includes('R12')) {
  out('\n=== ROW 12 (D3): ANOTHER login file is broken; the address edit of a good login still asks');
  writeFileSync(lf('kbad'), 'harness: claude-code\nstore: environment\nenv: [this is : not valid\n  - {'); await sleep(5000);
  out('  R12 broken file seen: ' + FYV(['config', 'status']).text.slice(0, 260));
  mkLogin('k12', OLD); const a0 = asserted; await edit('k12', NEW); await save(); await sleep(3500); out('  R12 question: ' + (await dlgText()).slice(0, 160)); out('  R12 ' + (await usePasskey()));
  out(`  R12: assertions +${asserted - a0}; file k12 now ${addrOf('k12')}; ${waiting()}`);
  mkLogin('k12b', OLD); await sleep(2000); writeFileSync(lf('k12b'), readFileSync(lf('k12b'), 'utf8').replace(OLD, NEW)); await sleep(6000);
  const s = FYV(['config', 'status']).text; const k = s.indexOf('k12b'); out('  R12 by hand with the broken file still there: ' + (k < 0 ? '(k12b NOT held)' : s.slice(k - 20, k + 300)));
}
if (ROWS.includes('R13')) {
  out('\n=== ROW 13 (dominik): a NEW login with a made-up key, added on the page the ordinary way');
  const listUrl = `${APP}/d/${enc(daemonId)}/settings/logins/logins`;
  const ctl13 = async (label: string): Promise<void> => { const body = clean(await page.locator('body').innerText().catch(() => '')); const i0 = Math.max(0, body.search(/Logins/)); out(`  [${label}] ${body.slice(i0, i0 + 900)}`); const c = await page.evaluate(() => [...document.querySelectorAll('button,a[href],input,textarea,select,[role=radio],[role=switch],[role=dialog]')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => { const h = e as HTMLInputElement; return `${e.tagName.toLowerCase()}[${h.type ?? ''}]:${(h.innerText || h.getAttribute('aria-label') || h.name || h.placeholder || '').toString().replace(/\\s+/g, ' ').slice(0, 40)}${h.tagName === 'INPUT' ? '=' + h.value.slice(0, 30) : ''}`; })); out('      controls: ' + c.filter(x => !/^(button\\[button\\]:(Find|Collapse|Mine|All|Agents|Ferret list)|a\\[\\]:(Look|Layout|Conv|Dict|Voice|Read|Key))/.test(x)).slice(0, 60).join(' | ')); };
  await page.goto('about:blank'); await page.goto(listUrl); await sleep(8000); const nn = page.getByRole('button', { name: 'Not now' }); if (await nn.isVisible().catch(() => false)) { await nn.click(); await sleep(1200); }
  await ctl13('logins list'); await page.screenshot({ path: join(U, `w60-R13-list-${W}.png`) });
  const addBtn = page.getByRole('button', { name: /add (a )?login|add a sign-in|new login|add login|^add\b/i }).or(page.getByRole('link', { name: /add (a )?login|add a sign-in|new login|add login/i })).first();
  if (await addBtn.isVisible().catch(() => false)) { out('  R13 pressing: ' + clean(await addBtn.innerText())); await addBtn.click(); await sleep(3000); await ctl13('after Add'); await page.screenshot({ path: join(U, `w60-R13-add-${W}.png`) }); } else out('  R13 NO add-login control found');
  { const more = page.getByText('Other tools and API keys').first(); if (await more.isVisible().catch(() => false)) { await more.click(); await sleep(2000); } const body = clean(await page.locator('body').innerText()); const k = body.indexOf('Other tools and API keys'); out('  R13 other tools text: ' + body.slice(k, k + 1500)); const c = await page.evaluate(() => [...document.querySelectorAll('button,a[href],input,select,summary')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => ((e as HTMLElement).innerText || (e as HTMLInputElement).placeholder || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').slice(0, 40))); out('  R13 controls: ' + c.filter(x => x !== '').slice(-45).join(' | ')); await page.screenshot({ path: join(U, `w60-R13-other-${W}.png`), fullPage: true }); }
  const dsRow = page.locator('div,li,section').filter({ hasText: /^DeepSeek/ }).filter({ has: page.getByRole('button', { name: 'Add key' }) }).last();
  const before = new Set(readdirSync(join(HOME, 'config', 'logins'))); const a0 = asserted;
  await dsRow.getByRole('button', { name: 'Add key' }).click(); await sleep(3000);
  const body2 = clean(await page.locator('body').innerText()); const k2 = body2.indexOf('DeepSeek'); out('  R13 after Add key: ' + body2.slice(k2, k2 + 900));
  const inputs = await page.evaluate(() => [...document.querySelectorAll('input,textarea,select')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => { const h = e as HTMLInputElement; return h.type + ':' + (h.placeholder || h.name || h.getAttribute('aria-label') || h.id) + '=' + h.value.slice(0, 30); })); out('  R13 inputs: ' + inputs.join(' | '));
  await page.screenshot({ path: join(U, `w60-R13-keyform-${W}.png`) });
  const keyIn = page.locator('input[type=password]').first(); if (await keyIn.isVisible().catch(() => false)) await keyIn.fill('sk-example-not-a-key'); else out('  R13 no password input; typing into the first empty text input'); 
  const btns = (await page.locator('button').allInnerTexts()).map(clean).filter(x => x !== ''); out('  R13 buttons: ' + btns.slice(-14).join(' | '));
  const go = page.getByRole('button', { name: /^(add|save|sign in|connect|create|add login|add key|save key)\b/i }).last(); if (await go.isVisible().catch(() => false)) { out('  R13 pressing: ' + clean(await go.innerText())); await go.click(); await sleep(4000); }
  out('  R13 a question now? ' + (await dlgText()).slice(0, 220)); if ((await dlgText()).startsWith('[data-step-up-dialog]')) out('  R13 ' + (await usePasskey())); await sleep(4000);
  const after = readdirSync(join(HOME, 'config', 'logins')).filter(x => !before.has(x)); out(`  R13 result: new files ${after.join(',') || '(none)'}; assertions +${asserted - a0}; ${waiting()}; dialog now: ${(await dlgText()).slice(0, 160)}; page: ${(await near(/Ready|works|added|Added|Needs|error|wrong/i, 260))}`);
  for (const nf of after) out('  R13 file ' + nf + ': ' + readFileSync(join(HOME, 'config', 'logins', nf), 'utf8').replace(/\n/g, ' ⏎ ').slice(0, 260));
  out('  R13 status: ' + FYV(['config', 'status']).text.slice(0, 300));
  { const a1 = asserted; const ins = await page.evaluate(() => [...document.querySelectorAll('input,textarea')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => { const h = e as HTMLInputElement; return h.type + ':' + (h.placeholder || h.name || h.getAttribute('aria-label') || h.id); })); out('  R13 key step inputs: ' + ins.join(' | ') + '; buttons: ' + (await page.locator('button').allInnerTexts()).map(clean).filter(x => x !== '').slice(-12).join(' | ')); await page.screenshot({ path: join(U, `w60-R13-keystep-${W}.png`) });
    const keyBox = page.locator('input[type=password], input[placeholder*="key" i], input[placeholder*="sk-" i]').first(); if (await keyBox.isVisible().catch(() => false)) { await keyBox.fill('sk-example-not-a-key'); const sv = page.getByRole('button', { name: /^(save|store|add|put|use)( key| the key)?\b/i }).last(); if (await sv.isVisible().catch(() => false)) { out('  R13 key step pressing: ' + clean(await sv.innerText())); await sv.click(); await sleep(5000); } else out('  R13 no key save button'); } else out('  R13 NO key input visible');
    out('  R13 key step: a question? ' + (await dlgText()).slice(0, 200)); if ((await dlgText()).startsWith('[data-step-up-dialog]')) out('  R13 ' + (await usePasskey())); await sleep(3000);
    out(`  R13 key step result: assertions +${asserted - a1}; ${waiting()}; page: ${await near(/Ready|Needs a key|works|stored|saved|error/i, 300)}; secret in files: ${/sk-example/.test(readFileSync(join(HOME, 'config', 'logins', 'claude-deepseek.yaml'), 'utf8'))}`); await page.screenshot({ path: join(U, `w60-R13-keydone-${W}.png`) }); }
}
if (ROWS.includes('R14')) {
  out('\n=== ROW 14 (brent): FIRST SETUP from the paired browser: import Claude Code (settings.json has an address)');
  const ctl14 = async (label: string): Promise<void> => { const body = clean(await page.locator('body').innerText().catch(() => '')); out(`  [${label}] ${body.slice(0, 1400)}`); const c = await page.evaluate(() => [...document.querySelectorAll('button,a[href],input,select,[role=radio],[role=checkbox],[role=dialog]')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => ((e as HTMLElement).innerText || (e as HTMLInputElement).placeholder || e.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').slice(0, 40)).filter(x => x !== '')); out('      controls: ' + c.slice(0, 50).join(' | ')); };
  await page.goto('about:blank'); await page.goto(`${APP}/d/${enc(daemonId)}`); await sleep(9000); const nn = page.getByRole('button', { name: 'Not now' }); if (await nn.isVisible().catch(() => false)) { await nn.click(); await sleep(1500); }
  await ctl14('first page'); await page.screenshot({ path: join(U, `w60-R14-first-${W}.png`) });
  out('  logins on disk before: ' + (existsSync(join(HOME, 'config', 'logins')) ? readdirSync(join(HOME, 'config', 'logins')).join(',') : '(none)') + '; pending: ' + JSON.stringify((await call('GET', '/v1/config/status')).json).slice(0, 200));
  for (let step = 1; step <= 5; step++) {
    const exp = page.getByRole('button', { name: /Express/ }).first(); if (step === 1 && await exp.isVisible().catch(() => false)) { out('  R14 pressing Express'); await exp.click(); await sleep(5000); }
    await ctl14('step ' + step); await page.screenshot({ path: join(U, `w60-R14-step${step}-${W}.png`) });
    await sleep(4000); const dlg = await dlgText(); if (dlg.startsWith('[data-step-up-dialog]')) { out('  R14 passkey question: ' + dlg.slice(0, 260)); out('  R14 ' + (await usePasskey())); }
    const nxt = step === 1 ? page.getByRole('button', { name: /Claude\s+Pro or Max/ }).first() : page.getByRole('button', { name: /^(Sign in to Claude|Continue|Next|Choose|Connect|Import|Use|Yes)/ }).first(); if (await nxt.isVisible().catch(() => false)) { out('  R14 pressing ' + clean(await nxt.innerText())); await nxt.click(); await sleep(4000); }
  }
  out('  relay lines in daemon log: ' + (readFileSync(join(HOME, 'logs', 'fyd.log'), 'utf8').split('\n').filter(l => /relay/i.test(l)).slice(0, 4).map(l => (l.match(/"message":"([^"]{0,160})/) ?? [])[1]).join(' // ')));
  out('  logins on disk after: ' + (existsSync(join(HOME, 'config', 'logins')) ? readdirSync(join(HOME, 'config', 'logins')).join(',') : '(none)') + '; assertions ' + asserted);
}
if (ROWS.includes('R15')) {
  out('\n=== ROW 15 (brent/niyah): paired browser, host Claude settings with a made-up address: Settings > Runtimes > Import');
  writeFileSync(join(USER_HOME, '.claude', 'CLAUDE.md'), '# made-up notes\nkeep it short\n');
  const dump = async (label: string, n = 1200): Promise<void> => { const body = clean(await page.locator('body').innerText().catch(() => '')); out(`  [${label}] ${body.slice(0, n)}`); const c = await page.evaluate(() => [...document.querySelectorAll('button,a[href],input,select,[role=radio],[role=checkbox]')].filter(e => (e as HTMLElement).getClientRects().length > 0).map(e => ((e as HTMLElement).innerText || (e as HTMLInputElement).placeholder || e.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').slice(0, 40)).filter(x => x !== '')); out('      controls: ' + c.slice(0, 40).join(' | ')); };
  const logins = (): string => (existsSync(join(HOME, 'config', 'logins')) ? readdirSync(join(HOME, 'config', 'logins')) : []).join(',') || '(none)';
  const a0 = asserted;
  // get past the first-setup chooser and get a passkey registered (skip the chooser)
  const sk = page.getByRole('button', { name: 'Skip for now' }).first(); if (await sk.isVisible().catch(() => false)) { await sk.click(); await sleep(3000); }
  for (let k = 0; k < 3; k++) { const add = page.getByRole('button', { name: /Add a passkey now|Add a passkey|Add passkey/i }).first(); if (await add.isVisible().catch(() => false)) { out('  pressing: ' + clean(await add.innerText())); await add.click(); await sleep(4000); } const un = page.getByRole('button', { name: 'Unlock this device' }); if (await un.isVisible().catch(() => false)) { await un.click(); await sleep(4000); } const co = page.getByRole('button', { name: 'Continue' }); if (await co.isVisible().catch(() => false)) { await co.click(); await sleep(2000); } }
  out(`  before import: registered ${registered}, asserted ${asserted}; logins ${logins()}`);
  await page.goto('about:blank'); await page.goto(`${APP}/d/${enc(daemonId)}/settings/runtimes/import`); await sleep(9000); const nn2 = page.getByRole('button', { name: 'Not now' }); if (await nn2.isVisible().catch(() => false)) { await nn2.click(); await sleep(1500); }
  { const body = clean(await page.locator('body').innerText()); const k = body.search(/Bring|Import/); out('  [import page main] ' + body.slice(Math.max(0, k - 50), k + 1500)); out('      choices: ' + (await page.locator('main label, main [role=radio], main button, main input[type=radio], main input[type=checkbox]').evaluateAll(els => els.map(e => ((e as HTMLElement).innerText || e.getAttribute('aria-label') || (e as HTMLInputElement).value || '').replace(/\s+/g, ' ').slice(0, 50)))).join(' | ')); } await page.screenshot({ path: join(U, `w60-R15-page-${W}.png`) });
  const all = page.getByText(/Bring everything/i).first(); if (await all.isVisible().catch(() => false)) { await all.click(); await sleep(1500); out('  chose: Bring everything'); } else out('  NO "Bring everything" choice seen');
  const nx = page.getByRole('button', { name: /^(Next|Continue|Bring|Import)/i }).last(); if (await nx.isVisible().catch(() => false)) { out('  pressing: ' + clean(await nx.innerText())); await nx.click(); await sleep(4000); }
  const nq = async (): Promise<number> => { let n = 0; for (let k = 0; k < 4; k++) { const d = await dlgText(); if (d.startsWith('[data-step-up-dialog]')) { n++; out('  passkey window ' + n + ': ' + d.slice(0, 520)); const dd = page.locator('[data-step-up-dialog]'); const b = dd.getByRole('button', { name: /passkey|continue|confirm|add/i }).filter({ hasNotText: /cancel/i }).last(); if (await b.isVisible().catch(() => false)) { out('   pressing: ' + clean(await b.innerText())); await b.click(); await sleep(5000); } else { out('   no button to press'); break; } } else break; } return n; };
  const asked = await nq(); await sleep(6000); await dump('after import', 900); await page.screenshot({ path: join(U, `w60-R15-done-${W}.png`) });
  out(`  R15: passkey questions ${asked}; assertions +${asserted - a0}; logins now: ${logins()}; ${waiting()}; pending via route: ${JSON.stringify(((await call('GET', '/v1/config/status')).json as { pending?: unknown })?.pending)}`);
  for (const nf of (existsSync(join(HOME, 'config', 'logins')) ? readdirSync(join(HOME, 'config', 'logins')) : [])) out('  login file ' + nf + ': ' + readFileSync(join(HOME, 'config', 'logins', nf), 'utf8').replace(/\n/g, ' ⏎ ').slice(0, 500));
  out('  fy config status: ' + FYV(['config', 'status']).text.slice(0, 300));
  await stopDaemon('SIGTERM'); await sleep(1500); const up2 = await startDaemon('k1c', TREE); out(`  after a restart: ready=${up2.ready}; ${waiting()}; pending: ${JSON.stringify(((await call('GET', '/v1/config/status')).json as { pending?: unknown })?.pending)}; logins ${logins()}; relay lines: ` + readFileSync(join(HOME, 'logs', 'fyd.log'), 'utf8').split('\n').filter(l => /relay entry|dialling/i.test(l)).slice(-2).map(l => (l.match(/"message":"([^"]{0,90})/) ?? [])[1]).join(' // '));
}
if (ROWS.includes('R16')) {
  out('\n=== ROW 16: RECON of the page routes (width ' + W + ')');
  // turn the board on so the Board/Agenda pages exist
  step('plugin on board', ['plugin', 'on', 'board'], 200); await stopDaemon('SIGTERM'); await sleep(2000); const upr = await startDaemon('k1r', TREE); out('  restarted: ' + upr.ready);
  step('board on', ['board', 'on', '--project', 'Unfiled'], 200);
  step('agenda add', ['agenda', 'add', '--help'], 600);
  await page.goto('about:blank'); await page.goto(`${APP}/d/${enc(daemonId)}`); await sleep(9000); { const nn = page.getByRole('button', { name: 'Not now' }); if (await nn.isVisible().catch(() => false)) { await nn.click(); await sleep(1200); } const un = page.getByRole('button', { name: 'Unlock this device' }); if (await un.isVisible().catch(() => false)) { await un.click(); await sleep(3000); } const sk = page.getByRole('button', { name: 'Skip for now' }); if (await sk.isVisible().catch(() => false)) { await sk.click(); await sleep(2000); } }
  const hrefs: string[] = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')].map(a => (a as HTMLAnchorElement).getAttribute('href') ?? '').filter(h => h.startsWith('/d/')))]);
  out('  nav hrefs: ' + hrefs.join(' , '));
  for (const h of hrefs.slice(0, 24)) { await page.goto('about:blank'); await page.goto(APP + h); await sleep(5000); const body = clean(await page.locator('main, body').first().innerText().catch(() => '')); out(`  [${h.replace(/^\/d\/[^/]+/, '')}] ${body.slice(0, 260)}`); }
}
out(`  total passkey assertions ${asserted}, registered ${registered}`);
await browser.close(); child.kill('SIGTERM');
out('W60 DONE');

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

import { spawn } from 'node:child_process';
const sleep2 = sleep;
const { chromium } = await import('playwright-core');
prepWorld(); rmSync(claudeFile, { force: true });
for (const d of [USER_HOME, join(USER_HOME, '.claude')]) chmodSync(d, 0o700);
setNum(42, 11, 37); mode('ok');
const up = await startDaemon('b1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
await sleep(4000);
writeClaude(Date.now() + 8 * 3600_000); writeCodex(); writeLogin('mine', 'claude-code'); writeLogin('mine-codex', 'codex');
await sleep(25_000); out(`  ${delta('25 s after the files (row 1 again)')}`);
// the app of THIS build, served in a child
const rootD = U; const portFile = join(rootD, 'site-port.txt'); const childTest = join(rootD, 'site-child.test.ts');
writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + TREE + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(2_400_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(2_000_000); });\n");
const child = spawn('bash', ['-c', `cd /home/kirin/updtest/wt-${TREE} && direnv exec . bun test --timeout 2300000 ${childTest} > ${rootD}/site-child.log 2>&1`], { stdio: 'ignore' });
for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
if (!existsSync(portFile)) { out('SITE BUILD FAILED ' + (existsSync(rootD + '/site-child.log') ? readFileSync(rootD + '/site-child.log', 'utf8').slice(-400) : '')); process.exit(3); }
const origin = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const mkPhone = async (w: number, h: number) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 500 ? 2 : 1, isMobile: w < 500, hasTouch: w < 500, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const mint = await call('POST', '/v1/pair/code', { form: 'phone' }); const pu = String(mint.json?.pairUrl ?? ''); const code = String(mint.json?.code ?? '');
  const fp = new Map(new URL(pu).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
  await page.goto(origin + '/pair'); await page.evaluate(h2 => { window.location.hash = h2; }, 'v1;url=' + encodeURIComponent('http://127.0.0.1:' + process.env.UT_PORT) + ';code=' + code + ';fp=' + fp);
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30000 }); await sleep(1500); await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('button', { name: 'Skip for now' }).or(page.locator('[data-first-passkey-offer]')).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
  if (await page.locator('[data-first-passkey-offer]').isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
  if (await page.getByRole('button', { name: 'Skip for now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Skip for now' }).click();
  return page;
};
const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const loginUrl = (id: string): string => `${origin}/d/${encodeURIComponent(daemonId)}/settings/logins/logins#machines/${encodeURIComponent(daemonId)}/sign-ins/${id}`;
const usageLook = async (page: import('playwright-core').Page, label: string): Promise<string> => {
  const el = page.locator('[data-login-usage]').first(); const n = await el.count();
  const txt = n === 0 ? '(no usage element)' : clean(await el.innerText());
  const whole = n === 0 ? '-' : await el.evaluate(e => { const r = e.getBoundingClientRect(); return `box ${Math.round(r.left)}..${Math.round(r.right)} of ${window.innerWidth} px; scrollWidth ${e.scrollWidth} vs clientWidth ${e.clientWidth}; page sideways scroll: ${document.documentElement.scrollWidth > window.innerWidth}; ellipsis: ${getComputedStyle(e).textOverflow === 'ellipsis'}; clipped: ${['hidden', 'clip'].includes(getComputedStyle(e).overflow)}`; });
  return `[${label}] usage: "${txt}" | ${whole}`;
};
const pressCheck = async (page: import('playwright-core').Page): Promise<string> => {
  const b = page.getByRole('button', { name: 'Check now' }).first();
  if ((await b.count()) === 0) return 'NO "Check now" button: ' + clean(await page.locator('[data-login-actions]').innerText().catch(() => '(none)')).slice(0, 200);
  await b.click(); await sleep(6000);
  const step = page.locator('[data-step-up-dialog]'); if (await step.isVisible().catch(() => false)) return 'a passkey window opened: ' + clean(await step.innerText()).slice(0, 200);
  return 'pressed; notice: ' + clean(await page.locator('[data-login-notice]').innerText().catch(() => '(none)')).slice(0, 200);
};
for (const [w, h, tag] of [[390, 844, '390'], [1280, 900, '1280']] as const) {
  out(`\n=== PAGE ${tag}: Settings > Logins > mine`);
  const page = await mkPhone(w, h);
  await page.goto(loginUrl('mine')); await sleep(6000);
  out(`  ${await usageLook(page, tag + ' on open (the number read at row 1)')}`);
  await page.screenshot({ path: join(U, `page-${tag}-open.png`) });
  setNum(70 + (w < 500 ? 1 : 2), 33, 37); last = count();
  out(`  ${tag}: Check now by a person at the page: ${await pressCheck(page)}`);
  out(`  ${delta(tag + ' after the press at the page')}`);
  out(`  ${await usageLook(page, tag + ' after the press (company said ' + (70 + (w < 500 ? 1 : 2)) + ')')}`);
  await page.screenshot({ path: join(U, `page-${tag}-pressed.png`) });
  out(`  ${tag}: press again: ${await pressCheck(page)}`);
  out(`  ${delta(tag + ' after the second press')}`);
  await page.context().close();
}
// ---- row 5 at the page: restart, the sentence without a number
out('\n=== ROW 5 at the page: restart the daemon, then the sentence without a number');
await stopDaemon('SIGTERM'); last = count();
const up2 = await startDaemon('b2', TREE); out(`  daemon ready=${up2.ready}`); await sleep(25_000);
out(`  ${delta('25 s after the restart')}`);
for (const [w, h, tag] of [[390, 844, '390'], [1280, 900, '1280']] as const) {
  const page = await mkPhone(w, h); await page.goto(loginUrl('mine')); await sleep(6000);
  out(`  ${await usageLook(page, tag + ' after restart')}`);
  await page.screenshot({ path: join(U, `page-${tag}-nonumber.png`) });
  if (w < 500) { out(`  ${tag}: Check now brings it back: ${await pressCheck(page)}`); out(`  ${delta('after that press')}`); out(`  ${await usageLook(page, tag + ' after the press')}`); }
  await page.context().close();
}
// ---- row 8 on a clean setup: only mine, a runtime on it
out('\n=== ROW 8 (clean: only the login mine, one runtime, one ferret)');
const rl = fyOut(['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']); out(`  runtime link: ${rl.slice(0, 160)}`);
await sleep(3000); out(`  runtimes: ${fyOut(['runtime', 'ls'])}`);
setNum(100, 40, 70, 2); last = count();
out(`  Check now: ${fyOut(['login', 'check', 'mine'])}`);
out(`  ${delta('after Check now (100%, reset in 2 min)')}`);
out(`  runtimes now: ${fyOut(['runtime', 'ls'])}`);
const r1 = await call('GET', '/v1/runtimes'); out(`  GET /v1/runtimes: HTTP ${r1.status} ${r1.text.slice(0, 700)}`);
const fr = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-host', name: 'W8', prompt: 'hi' }); out(`  start a ferret on it now: HTTP ${fr.status} ${fr.text.slice(0, 260)}`);
{ const page = await mkPhone(390, 844); await page.goto(loginUrl('mine')); await sleep(6000); out(`  ${await usageLook(page, '390 while at 100%')}`); out(`  page text near the login: ${clean(await page.locator('body').innerText()).slice(0, 500)}`); await page.screenshot({ path: join(U, 'page-390-100.png') }); await page.context().close(); }
await sleep(150_000);
out(`  150 s later: runtimes: ${fyOut(['runtime', 'ls'])}`);
const fr2 = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-host', name: 'W8b', prompt: 'hi' }); out(`  start a ferret on it after the reset: HTTP ${fr2.status} ${fr2.text.slice(0, 200)}`);
out(`  ${delta('150 s later, no press')}`);
await browser.close(); child.kill('SIGTERM');
out('\nW4804B DONE');

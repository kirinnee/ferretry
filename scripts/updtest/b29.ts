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
const { chromium } = await import('playwright-core');
prepWorld();
const up = await startDaemon('b1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
out(`plugin on board: ${fyOut(['plugin', 'on', 'board']).slice(0, 160)}`);
await stopDaemon('SIGTERM'); const up2 = await startDaemon('b2', TREE); out(`restarted ready=${up2.ready}`); await sleep(4000);
out(`runtime link: ${fyOut(['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']).slice(0, 80)}`); await sleep(3000);
const start = async (name: string): Promise<string> => { for (let i = 0; i < 4; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-host', name, prompt: 'hi' }); if (r.status < 300) return String(r.json?.id ?? ''); await sleep(5000); } return ''; };
const L = await start('lead'); await sleep(10_000);
out(`stage help: ${fyOut(['task', 'stage', '--help']).slice(0, 500)}`);
const mk = (title: string): string => { const r = fyOut(['task', 'new', title, '--kind', 'chore', '--assignee', L, '--project', 'Unfiled', '--public', '--ask', 'a made-up ask', '--ask-source', 'made-up', '--premise', 'made up', '--context', 'made up', '--brief', 'made up', '--how-to-test', '1. made up']); return r; };
const t1 = mk('Old card job'); out(`  task 1: ${t1.slice(0, 200)}`); const T1 = (t1.match(/&?([CF]\d+) created/) ?? ['', ''])[1] as string;
const T2 = '';
out(`  stage ${T1} triage: ${fyOut(['task', 'triage', T1, '--kind', 'make', '--size', 'small', '--risk', 'low']).slice(0, 200)}`);
for (const st of ['spec', 'plans', 'work', 'built']) out(`  stage ${T1} ${st}: ${fyOut(['task', 'stage', T1, st, '--reason', 'made up walk']).slice(0, 200)}`);
out(`  board: ${fyOut(['board', '--project', 'Unfiled']).replace(/\s+/g, ' ').slice(0, 600)}`);
// the app
const rootD = U; const portFile = join(rootD, 'site-port.txt'); const childTest = join(rootD, 'site-child.test.ts');
writeFileSync(childTest, "import { test, setDefaultTimeout } from 'bun:test'; import { writeFileSync } from 'node:fs'; import { buildSite, serveSite } from '/home/kirin/updtest/wt-" + TREE + "/packages/app/tests/realworld/bad-network/site.ts'; setDefaultTimeout(2_400_000); test('serve', async () => { const b = await buildSite('off'); const s = serveSite(b.files); writeFileSync('" + portFile + "', String(s.port)); await Bun.sleep(2_000_000); });\n");
const child = spawn('bash', ['-c', `cd /home/kirin/updtest/wt-${TREE} && direnv exec . bun test --timeout 2300000 ${childTest} > ${rootD}/site-child.log 2>&1`], { stdio: 'ignore' });
for (let i = 0; i < 180 && !existsSync(portFile); i++) await sleep(2000);
if (!existsSync(portFile)) { out('SITE BUILD FAILED'); process.exit(3); }
const origin = 'http://127.0.0.1:' + readFileSync(portFile, 'utf8');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
const page = await ctx.newPage();
{ const mint = await call('POST', '/v1/pair/code', { form: 'phone' }); const pu = String(mint.json?.pairUrl ?? ''); const code = String(mint.json?.code ?? '');
  const fp = new Map(new URL(pu).hash.slice(1).split(';').slice(1).map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)])).get('fp') ?? '';
  await page.goto(origin + '/pair'); await page.evaluate(h2 => { window.location.hash = h2; }, 'v1;url=' + encodeURIComponent('http://127.0.0.1:' + process.env.UT_PORT) + ';code=' + code + ';fp=' + fp);
  await page.getByRole('button', { name: 'Connect', exact: true }).waitFor({ timeout: 30000 }); await sleep(1500); await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('button', { name: 'Skip for now' }).or(page.locator('[data-first-passkey-offer]')).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
  if (await page.locator('[data-first-passkey-offer]').isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined);
  if (await page.getByRole('button', { name: 'Skip for now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Skip for now' }).click();
  if (await page.getByRole('button', { name: 'Not now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Not now' }).click().catch(() => undefined); }
const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const home = `${origin}/d/${encodeURIComponent(daemonId)}`;
const boardUrls = ['work', 'board', 'work/board'];
let boardUrl = '';
for (const u of boardUrls) { await page.goto(`${home}/${u}`); await sleep(5000); const body = clean(await page.locator('body').innerText()); if (/Ready|Doing|done hidden/i.test(body) && !/not found/i.test(body)) { boardUrl = `${home}/${u}`; break; } }
out(`board page url: ${boardUrl || '(not found by guess; home text: ' + clean(await page.locator('body').innerText()).slice(0, 300) + ')'}`);
const lanes = async (label: string): Promise<void> => { const body = clean(await page.locator('body').innerText()); const cards = await page.locator('[data-lane] [data-task], [data-lane] li, [data-task-card]').count().catch(() => -1); out(`  [${label}] "Old card job" on the page: ${/Old card job/.test(body)}; "Renamed job": ${/Renamed job/.test(body)}; done hidden: ${(body.match(/\d+ done hidden/) ?? ['(none)'])[0]}; lanes text: ${body.slice(0, 380)}`); };
// row 1: opened
if (boardUrl !== '') {
  await lanes('1 opened (card kept on this device)');
  await page.goto(home); await sleep(3000);          // row 2: left
  out('  2 left the board page (home)');
  out(`  3 task done and renamed (page closed): rename ${(() => { const y = fy(TREE, ['task', 'show', T1, '--yaml']).out; const p = join(U, 'ren.yaml'); writeFileSync(p, y.replace('title: Old card job', 'title: Renamed job')); return fyOut(['task', 'patch', T1, '--file', p]).slice(0, 120); })()}; stage proven ${fyOut(['task', 'stage', T1, 'proven', '--reason', 'made up']).slice(0, 120)}; stage done ${fyOut(['task', 'stage', T1, 'done', '--reason', 'made up']).slice(0, 200)}; board now: ${fyOut(['board', '--project', 'Unfiled']).replace(/\s+/g, ' ').slice(0, 300)}`);
  await page.goto(boardUrl); await sleep(7000); await lanes('3 opened again');
  await page.reload(); await sleep(7000); await lanes('4a after a reload');
  await stopDaemon('SIGTERM'); const up3 = await startDaemon('b3', TREE); await sleep(5000); out(`  daemon restarted ready=${up3.ready}`); await page.reload(); await sleep(9000); await lanes('4b after a daemon restart + reload');
  // away: a second task changes while the machine is away
  out(`  5 machine away: stop the daemon, then open the page`);
  await stopDaemon('SIGTERM'); await page.reload().catch(() => undefined); await sleep(8000); await lanes('5 machine away (kept cards stay)');
  const up4 = await startDaemon('b4', TREE); await sleep(12000); await lanes('5 machine back');
  await page.screenshot({ path: join(U, 'b29-390.png') });
}
await browser.close(); child.kill('SIGTERM');
out('B29 DONE');

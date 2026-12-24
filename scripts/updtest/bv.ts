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
const up = await startDaemon('v1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
out(`fy board --help: ${fyOut(['board', '--help']).slice(0, 600)}`);
out(`plugin on board: ${fyOut(['plugin', 'on', 'board']).slice(0, 300)}`);
for (let i = 0; i < 40; i++) { await sleep(2000); const r = await call('GET', '/v1/pair/identity').catch(() => undefined); if (r?.status === 200) break; }
await sleep(5000); out(`daemon back; pid file says ${(await import('node:fs')).readFileSync(join(U, 'daemon.pid'), 'utf8').trim()}`);
out(`fy board status: ${fyOut(['board', 'status']).slice(0, 300)}`);
out(`runtime link: ${fyOut(['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']).slice(0, 120)}`); await sleep(3000);
const start = async (name: string, extra: Record<string, unknown> = {}): Promise<string> => { for (let i = 0; i < 4; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-host', name, prompt: 'hi', ...extra }); out(`  start ${name}: HTTP ${r.status} ${r.text.slice(0, 160)}`); if (r.status < 300) return String(r.json?.id ?? ''); await sleep(5000); } return ''; };
const envOf = (id: string): Record<string, string> | undefined => { for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) { try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (env.includes(`FY_SESSION_ID=${id}`) && env.some(e => e.startsWith('FY_SESSION_TOKEN='))) return Object.fromEntries(env.filter(e => e.includes('=')).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])); } catch { /* gone */ } } return undefined; };
const cli = join(process.env.UT_CBIN as string, 'fy');
const envCache: Record<string, Record<string, string>> = {};
const as = (id: string, args: string[]): string => { const e = envOf(id) ?? envCache[id]; if (e !== undefined) envCache[id] = e; if (e === undefined) return 'NO PROCESS ENV'; const r = run([cli, ...args], { cwd: PROJ, env: { ...envFor(), ...e } }); return `rc=${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').trim().slice(0, 900)}`; };
const noteCount = (t: string, word: string): number => (t.match(new RegExp(word, 'g')) ?? []).length;
out('\n=== SETUP: lead L (running, automatic), helper H under it, a task');
const L = await start('lead'); await sleep(12_000);
const tmake = fyOut(['task', 'new', 'Made-up job', '--kind', 'chore', '--ask', 'a made-up ask', '--ask-source', 'made-up', '--premise', 'made up', '--context', 'made up', '--brief', 'made up', '--how-to-test', '1. made up']); out(`  owner task create: ${tmake}`);
const T0 = /\b([A-Z]\d+|[A-Za-z0-9-]{6,})\b/.exec(tmake.replace(/^rc=\d+ /, ''))?.[1] ?? '';
const tid0 = (tmake.match(/F\d+/) ?? [''])[0]; out(`  lead claims ${tid0}: ${as(L, ['task', 'claim', tid0])}`);
const H = await start('helper', { parent: L }); await sleep(12_000);
out(`  helper env found: ${envOf(H) !== undefined}`);
const tid = (tmake.match(/F\d+/) ?? [''])[0];
const hcreate = as(H, ['task', 'new', 'Helper part', '--kind', 'chore', '--parent', tid, '--brief', 'made up', '--how-to-test', '1. made up']); out(`  helper task create: ${hcreate}`);
const HT = (hcreate.match(/F\d+/g) ?? []).find(x => x !== tid) ?? '';
out(`  helper claims ${HT}: ${as(H, ['task', 'claim', HT])}`);
out(`  task show: ${fyOut(['task', 'show', HT]).slice(0, 400)}`);
// ---- page of the lead's chat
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
  if (await page.getByRole('button', { name: 'Skip for now' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Skip for now' }).click(); }
const daemonId = String(((await call('GET', '/v1/pair/identity')).json as { daemonId?: string })?.daemonId ?? '');
const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const chat = `${origin}/d/${encodeURIComponent(daemonId)}/ferrets/${L}/chat`;
await page.goto(chat); await sleep(7000);
const chips = async (): Promise<string> => { const rows = page.locator('[data-transcript-kind]'); const n = await rows.count(); const out2: string[] = []; for (let i = 0; i < n; i++) { const r = rows.nth(i); out2.push(`${await r.getAttribute('data-transcript-kind')}:"${clean(await r.innerText()).slice(0, 110)}"`); } return `${n} rows: ${out2.join(' | ')}`; };
// ---- ROW 1
out('\n=== ROW 1: lead RUNNING; helper says done on its task while the task is still in New');
out(`  lead record before: ${(await call('GET', `/v1/ferrets/${L}`)).text.slice(0, 200)}`);
out(`  helper signal done: ${as(H, ['signal', 'done', 'finished the made-up part'])}`);
await sleep(15_000);
out(`  lead's chat rows (page, 390): ${await chips()}`);
out(`  body mentions: Board=${noteCount(await page.locator('body').innerText(), 'Ferretry · Board')} You=${noteCount(clean(await page.locator('body').innerText()), '\\bYou\\b')}`);
await page.screenshot({ path: join(U, 'bv-row1-390.png') });
out(`  transcript (fy): ${fyOut(['transcript', L, '--json', '--limit', '12']).slice(0, 1100)}`);
out(`  fy queue lead: ${fyOut(['queue', L]).slice(0, 900)}`);
out(`  sends of the lead: ${(await call('GET', `/v1/ferrets/${L}/sends`)).text.slice(0, 900)}`);
// ---- ROW 2
out('\n=== ROW 2: lead stopped BY HAND (the owner), same done twice');
out(`  lead record before the stop: ${(await call('GET', `/v1/ferrets/${L}`)).text.slice(0, 160)}`);
out(`  owner stops the lead (orphan: the helper keeps running): ${fyOut(['stop', 'orphan', L, '--yes']).slice(0, 240)}`); await sleep(6000);
const rec1 = (await call('GET', `/v1/ferrets/${L}`)).text; out(`  lead record after stop: ${rec1.slice(0, 500)}`);
const tr1 = fyOut(['transcript', L, '--json', '--limit', '40']); 
out(`  helper done again (1): ${as(H, ['signal', 'done', 'finished the made-up part'])}`); await sleep(10_000);
out(`  helper done again (2, same key): ${as(H, ['signal', 'done', 'finished the made-up part'])}`); await sleep(10_000);
const rec2 = (await call('GET', `/v1/ferrets/${L}`)).text;
out(`  lead record after: ${rec2.slice(0, 500)}`);
out(`  lead state same as before: ${rec1 === rec2 ? 'record IDENTICAL' : 'record CHANGED'}; state now ${String((JSON.parse(rec2) as any).state)}`);
const tr2 = fyOut(['transcript', L, '--json', '--limit', '40']); out(`  transcript before/after the dones: ${tr1.length} / ${tr2.length} chars -> ${tr1 === tr2 ? 'IDENTICAL, nothing typed' : 'CHANGED'}`);
const shown = fyOut(['task', 'show', HT, '--yaml']); out(`  task ${HT} notes: 'Not delivered' x${noteCount(shown, 'Not delivered')}; ${shown.slice(0, 700)}`);
out(`  fy queue lead (after stop): ${fyOut(['queue', L]).slice(0, 700)}`);
out(`  parent task: ${fyOut(['task', 'show', tid, '--yaml']).slice(0, 500)}`);
await browser.close(); child.kill('SIGTERM');
out('\nBV DONE');

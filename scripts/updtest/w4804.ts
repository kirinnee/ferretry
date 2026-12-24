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
rmSync(claudeFile, { force: true });
for (const d of [USER_HOME, join(USER_HOME, '.claude')]) chmodSync(d, 0o700);
out('=== SETUP: company says (made-up) five-hour 42, seven-day 11; codex 37; no sign-in files yet');
setNum(42, 11, 37); mode('ok');
const up = await startDaemon('w1', TREE); out(`daemon ready=${up.ready} (${up.ms} ms)`);
if (!up.ready) { out('DAEMON DID NOT START'); process.exit(2); }
await sleep(5000);
out(`  ${delta('after the daemon start, no files')}`);

// ---------------- ROW 1
out('\n=== ROW 1: the two sign-in files and the two login files are written while the daemon runs');
writeClaude(Date.now() + 8 * 3600_000); writeCodex(); writeLogin('mine', 'claude-code'); writeLogin('mine-codex', 'codex');
await sleep(25_000);
out(`  ${delta('25 s after writing')}`);
out(`  logins:\n    ${await logins()}`);
out(`  fy login ls: ${fyOut(['login', 'ls'])}`);

// ---------------- ROW 2 (command half; the page half is the browser part)
out('\n=== ROW 2: Check now by command, one press each, numbers changed at the company before each');
setNum(55, 23, 61);
out(`  press 1: ${fyOut(['login', 'check', 'mine'])}`);
out(`  ${delta('after press 1 (claude)')}`);
out(`  press 1 codex: ${fyOut(['login', 'check', 'mine-codex'])}`);
out(`  ${delta('after press 1 (codex)')}`);
setNum(56, 24, 62);
out(`  press 2: ${fyOut(['login', 'check', 'mine'])}`);
out(`  ${delta('after press 2 (claude)')}`);
out(`  logins:\n    ${await logins()}`);

// ---------------- ROW 3
out('\n=== ROW 3: a ferret with its own token, and the same ferret with the machine\'s own access');
out(`  runtimes before: ${fyOut(['runtime', 'ls'])}`);
const link = fyOut(['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']); out(`  runtime link: ${link}`);
await sleep(3000);
out(`  runtimes: ${fyOut(['runtime', 'ls'])}`);
const rt = /\bcc-host\b/.test(fyOut(['runtime', 'ls'])) ? 'cc-host' : '';
let fid = '';
for (let i = 0; i < 4 && fid === ''; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: rt, name: 'W3', prompt: 'hi' }); out(`  start ferret: HTTP ${r.status} ${r.text.slice(0, 160)}`); if (r.status < 300) fid = String(r.json?.id ?? ''); else await sleep(5000); }
await sleep(12_000);
const envOf = (id: string): Record<string, string> | undefined => { for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) { try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (env.includes(`FY_SESSION_ID=${id}`) && env.some(e => e.startsWith('FY_SESSION_TOKEN='))) return Object.fromEntries(env.filter(e => e.includes('=')).map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])); } catch { /* gone */ } } return undefined; };
const fenv = fid === '' ? undefined : envOf(fid);
out(`  ferret ${fid}; its pane env found: ${fenv !== undefined} (FY_SESSION_TOKEN present: ${fenv?.FY_SESSION_TOKEN !== undefined})`);
last = count();
if (fenv !== undefined) {
  const cli = join(process.env.UT_CBIN as string, 'fy');
  const asFerret = (e: Record<string, string>): string => { const r = run([cli, 'login', 'check', 'mine'], { cwd: PROJ, env: e }); return `rc=${r.code} ${(r.out + r.err).replace(/\s+/g, ' ').trim().slice(0, 500)}`; };
  out(`  (a) with its own token: ${asFerret({ ...envFor(), ...fenv })}`);
  out(`  ${delta('after (a)')}`);
  const { FY_SESSION_TOKEN: _t, ...noTok } = fenv;
  out(`  (b) same ferret, machine's own access (its session token removed, session id kept): ${asFerret({ ...envFor(), ...noTok })}`);
  out(`  ${delta('after (b)')}`);
  out(`  (c) control, the owner at the host: ${fyOut(['login', 'check', 'mine'])}`);
  out(`  ${delta('after (c) control')}`);
}

// ---------------- ROW 4
out('\n=== ROW 4: five Claude login files a..e written, removed, written again within 10 minutes');
const t4 = Date.now();
for (const id of ['a', 'b', 'c', 'd', 'e']) writeLogin(id, 'claude-code');
await sleep(20_000); out(`  ${delta('20 s after writing a..e')}`);
for (const id of ['a', 'b', 'c', 'd', 'e']) rmSync(join(loginDir, `${id}.yaml`), { force: true });
await sleep(15_000); out(`  ${delta('15 s after removing them')}`);
for (const id of ['a', 'b', 'c', 'd', 'e']) writeLogin(id, 'claude-code');
await sleep(25_000); out(`  ${delta(`25 s after writing again (all inside ${Math.round((Date.now() - t4) / 1000)} s)`)}`);
out(`  logins now:\n    ${await logins()}`);

// ---------------- ROW 5
out('\n=== ROW 5: restart of the daemon with all of them there');
const st = await stopDaemon('SIGTERM'); out(`  daemon stopped (exited=${st.exited})`);
last = count();
const up2 = await startDaemon('w2', TREE); out(`  daemon ready=${up2.ready}`);
await sleep(25_000);
out(`  ${delta('25 s after the restart')}`);
out(`  logins:\n    ${await logins()}`);
out(`  fy login ls: ${fyOut(['login', 'ls'])}`);
out(`  Check now: ${fyOut(['login', 'check', 'mine'])}`);
out(`  ${delta('after Check now')}`);
out(`  logins:\n    ${await logins()}`);

// ---------------- ROW 6
out('\n=== ROW 6: expiresAt in the past, Check now');
writeClaude(Date.now() - 3600_000);
const sh0 = sha(claudeFile); const mt0 = statSync(claudeFile).mtimeMs; await sleep(20_000); last = count();
out(`  file sha ${sh0}, mtime ${mt0}`);
out(`  Check now: ${fyOut(['login', 'check', 'mine'])}`);
out(`  ${delta('after Check now with an expired token')}`);
out(`  file after: sha ${sha(claudeFile)} mtime ${statSync(claudeFile).mtimeMs} -> ${sha(claudeFile) === sh0 && statSync(claudeFile).mtimeMs === mt0 ? 'byte for byte the same, untouched' : 'CHANGED'}`);
writeClaude(Date.now() + 8 * 3600_000); await sleep(20_000);
out(`  (back to a good file) ${delta('20 s after restoring a good file')}`);

// ---------------- ROW 7
out('\n=== ROW 7: the company answers 401 on Check now');
setNum(60, 30, 66); mode('401'); last = count();
out(`  Check now: ${fyOut(['login', 'check', 'mine'])}`);
await sleep(30_000);
out(`  ${delta('30 s after (one press; any second try would show here)')}`);
out(`  logins:\n    ${await logins()}`);
const hits = Bun.spawnSync(['bash', '-c', `grep -rlaF made-up-access '${U}' 2>/dev/null | grep -v company | head; echo ---; grep -rlaF made-up-refresh '${U}' 2>/dev/null | head; echo ---; grep -c made-up-access ${U}/logs/*.log ${HOME}/logs/* 2>/dev/null | grep -v ':0' | head`], { stdout: 'pipe' }).stdout.toString().replace(/\n/g, ' | ');
out(`  files under the whole run folder that hold the made-up token / refresh: ${hits}`);
mode('ok');

// ---------------- ROW 8
out('\n=== ROW 8: 100% on the five-hour window, reset in 2 minutes');
setNum(100, 40, 70, 2); last = count();
out(`  Check now: ${fyOut(['login', 'check', 'mine'])}`);
out(`  ${delta('after Check now')}`);
out(`  logins (full):\n    ${await logins()}`);
out(`  runtimes: ${fyOut(['runtime', 'ls'])}`);
out(`  ferret record: ${((await call('GET', `/v1/ferrets/${fid}`)).text).slice(0, 300)}`);
await sleep(150_000);
out(`  150 s later: logins:\n    ${await logins()}`);
out(`  runtimes: ${fyOut(['runtime', 'ls'])}`);
out(`  ${delta('150 s later, with no press')}`);
out('\nW4804 DONE');

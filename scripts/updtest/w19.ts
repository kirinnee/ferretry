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

import { appendFileSync } from 'node:fs'; import { execSync } from 'node:child_process';
prepWorld();
const up = await startDaemon('w1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
out(`plugin on board: ${fyOut(['plugin', 'on', 'board']).slice(0, 100)}`);
await stopDaemon('SIGTERM'); const up2 = await startDaemon('w2', TREE); out(`restarted ready=${up2.ready}`); await sleep(4000);
out(`board on: ${fyOut(['board', 'on', '--project', 'Unfiled']).slice(0, 120)}`);
out(`runtime link: ${fyOut(['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']).slice(0, 80)}`); await sleep(3000);
out(`watch help: ${fyOut(['watch', 'start', '--help']).slice(0, 900)}`);
const start = async (name: string): Promise<string> => { for (let i = 0; i < 4; i++) { const r = await call('POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'auto', runtime: 'cc-host', name, prompt: 'hi' }); if (r.status < 300) return String(r.json?.id ?? ''); await sleep(5000); } return ''; };
const mkTask = (title: string, L: string): string => { const r = fyOut(['task', 'new', title, '--kind', 'chore', '--assignee', L, '--project', 'Unfiled', '--public', '--ask', 'a made-up ask', '--ask-source', 'made-up', '--premise', 'made up', '--context', 'made up', '--brief', 'made up', '--how-to-test', '1. made up']); return (r.match(/&?([CF]\d+) created/) ?? ['', ''])[1]; };
const watchMsgs = async (L: string, T: string): Promise<string[]> => { try { const j = (await call('GET', `/v1/ferrets/${L}/sends`)).json as { sends: { sendId: string; message: string }[] }; return j.sends.filter(s => s.sendId.includes(`watch:${T}`) || s.message.includes(`Watch ${T}`) || s.message.includes(`Watch &${T}`)).map(s => `${s.sendId} :: ${s.message.replace(/\s+/g, ' ').slice(0, 420)}`); } catch (e) { return ['(ledger unreadable ' + String(e).slice(0, 80) + ')']; } };
const away = (L: string): string => fyOut(['stop', 'orphan', L, '--yes']).slice(0, 100);
const back = (L: string): string => fyOut(['send', L, 'hello again']).slice(0, 100);
const logf = (n: string): string => join(PROJ, n);
const startW = (T: string, L: string, target: string, rules: string[], probe = 'command'): string => fyOut(['watch', 'start', T, '--probe', probe, '--target', target, '--every', '30', '--wake', L, ...rules.flatMap(r => ['--rule', r])]).slice(0, 300);
const report = async (row: string, L: string, T: string, extra = ''): Promise<void> => { const m = await watchMsgs(L, T); out(`  [${row}] ${T}: "Watch ${T}:" messages the lead got: ${m.length}${extra}\n${m.map((x, i) => `     #${i + 1}: ${x}`).join('\n')}\n     watch show: ${fyOut(['watch', 'show', T]).slice(0, 300)}`); };
const rows: Record<string, () => Promise<void>> = {
  R3b: async () => { const L = await start('l3b'); await sleep(8000); const T = mkTask('r3b', L); writeFileSync(logf('r3b.log'), 'ok\n'); out(`R3b start (probe = cat r3b.log, no restart): ${startW(T, L, 'cat r3b.log', ['contains:ERROR'])}`); await sleep(40_000); out(`R3b away: ${away(L)}`); appendFileSync(logf('r3b.log'), 'ERROR boom\n'); await sleep(65_000); out('R3b: the file is removed now (the probe fails)'); const { unlinkSync } = await import('node:fs'); unlinkSync(logf('r3b.log')); await sleep(65_000); out(`R3b back: ${back(L)}`); await sleep(15_000); await report('R3b just after back (15 s)', L, T); await sleep(60_000); await report('R3b 75 s after back', L, T); },
  R3c: async () => { const L = await start('l3c'); await sleep(8000); const T = mkTask('r3c', L); writeFileSync(logf('r3c.log'), 'ok\n'); out(`R3c start: ${startW(T, L, 'if [ -e fail.flag ]; then exit 137; fi; cat r3c.log', ['contains:ERROR'])}`); await sleep(40_000); out(`R3c away: ${away(L)}`); appendFileSync(logf('r3c.log'), 'ERROR boom\n'); await sleep(65_000); writeFileSync(logf('fail.flag'), 'x\n'); out('R3c: probe now exits 137'); await sleep(65_000); out(`R3c back: ${back(L)}`); await sleep(15_000); await report('R3c 15 s after back', L, T); await sleep(60_000); await report('R3c 75 s after back', L, T); },
  R9: async () => { const L = await start('l9'); await sleep(8000); const T = mkTask('r9', L); writeFileSync(logf('r9.log'), 'ok\n'); out(`R9 start: ${startW(T, L, 'tail -n 5 r9.log', ['contains:ERROR'])}`); await sleep(40_000); out(`R9 away: ${away(L)}`); appendFileSync(logf('r9.log'), 'ERROR boom\n'); await sleep(100_000); await report('R9 before the kill', L, T); writeFileSync(logf('r9.log'), 'ok\n'); const k = await stopDaemon('SIGKILL'); out(`R9 daemon killed hard: pid ${k.pid} exited=${k.exited}`); await sleep(3000); const u = await startDaemon('w9', TREE); out(`R9 daemon back ready=${u.ready}`); await sleep(8000); out(`R9 back: ${back(L)}`); await sleep(20_000); await report('R9 20 s after back', L, T); await sleep(60_000); await report('R9 80 s after back', L, T); },
  R1: async () => { const L = await start('l1'); await sleep(8000); const T = mkTask('r1', L); writeFileSync(logf('r1.log'), 'ok\n'); out(`R1 start: ${startW(T, L, 'tail -n 5 r1.log', ['contains:ERROR'])}`); await sleep(40_000); out(`R1 away: ${away(L)}`); appendFileSync(logf('r1.log'), 'ERROR boom\n'); await sleep(190_000); out(`R1 back: ${back(L)}`); await sleep(60_000); await report('R1 after 60 s back', L, T); await sleep(120_000); await report('R1 two more minutes later', L, T); },
  R2: async () => { const L = await start('l2'); await sleep(8000); const T = mkTask('r2', L); writeFileSync(logf('r2.log'), 'ok\n'); out(`R2 start: ${startW(T, L, 'tail -n 5 r2.log', ['contains:ERROR'])}`); await sleep(40_000); out(`R2 away: ${away(L)}`); appendFileSync(logf('r2.log'), 'ERROR boom\n'); await sleep(33_000); writeFileSync(logf('r2.log'), 'ok\n'); out(`R2 back: ${back(L)}`); await sleep(70_000); await report('R2 one owed wake', L, T); },
  R3: async () => { const L = await start('l3'); await sleep(8000); const T = mkTask('r3', L); writeFileSync(logf('r3.log'), 'ok\n'); out(`R3 start: ${startW(T, L, 'tail -n 5 r3.log', ['contains:ERROR'])}`); await sleep(40_000); out(`R3 away: ${away(L)}`); appendFileSync(logf('r3.log'), 'ERROR boom\n'); await sleep(70_000); out(`R3 stop watch: ${fyOut(['watch', 'stop', T]).slice(0, 100)}`); out(`R3 start with a missing file: ${startW(T, L, 'cat missing-r3.log', ['contains:ERROR'])}`); await sleep(75_000); out(`R3 back: ${back(L)}`); await sleep(70_000); await report('R3 two different findings', L, T); },
  R4: async () => { const L = await start('l4'); await sleep(8000); const T = mkTask('r4', L); writeFileSync(logf('r4.log'), 'ok\n'); out(`R4 start: ${startW(T, L, 'tail -n 5 r4.log', ['contains:ERROR'])}`); await sleep(40_000); out(`R4 away: ${away(L)}`); appendFileSync(logf('r4.log'), 'ERROR boom\n'); await sleep(100_000); out(`R4 back: ${back(L)}`); await sleep(6000); out(`R4 stop again during the retry: ${away(L)}`); await sleep(40_000); out(`R4 back for good: ${back(L)}`); await sleep(70_000); await report('R4 a send that fails', L, T); },
  R5: async () => { const L = await start('l5'); await sleep(8000); const T = mkTask('r5', L); writeFileSync(logf('r5.log'), 'ok\n'); out(`R5 start: ${startW(T, L, 'tail -n 5 r5.log', ['contains:ERROR'])}`); await sleep(40_000); out(`R5 away: ${away(L)}`); appendFileSync(logf('r5.log'), 'ERROR boom\n'); await sleep(100_000); out(`R5 task drop: ${fyOut(['task', 'drop', T, '--reason', 'made up']).slice(0, 150)}`); out(`R5 back: ${back(L)}`); await sleep(70_000); await report('R5 task dropped while owed', L, T); },
  R7: async () => { const L = await start('l7'); await sleep(8000); const T = mkTask('r7', L); writeFileSync(logf('p99.txt'), '100\n'); out(`R7 start: ${startW(T, L, 'cat p99.txt', ['above:500'])}`); await sleep(40_000); out(`R7 away: ${away(L)}`); for (const v of ['820', '831', '815']) { writeFileSync(logf('p99.txt'), v + '\n'); await sleep(33_000); } out(`R7 back: ${back(L)}`); await sleep(70_000); await report('R7 number watch', L, T); },
  R8: async () => { const L = await start('l8'); await sleep(8000); const T = mkTask('r8', L); writeFileSync(logf('r8.log'), 'ok\n'); out(`R8 start: ${startW(T, L, 'tail -n 5 r8.log', ['contains:ERROR', 'contains:OOM'])}`); await sleep(40_000); out(`R8 away: ${away(L)}`); writeFileSync(logf('r8.log'), 'ERROR boom\n'); await sleep(33_000); writeFileSync(logf('r8.log'), 'OOM killed\n'); await sleep(33_000); out(`R8 back: ${back(L)}`); await sleep(70_000); await report('R8 two phrases', L, T); },
};
for (const k of (process.env.UT_ROWS ?? 'R1,R2,R3,R4,R5,R7,R8').split(',')) { out(`\n=== ${k}`); await rows[k]!().catch(e => out(`ROW CRASHED: ${String(e).slice(0, 300)}`)); }
if ((process.env.UT_ROWS ?? '').includes('R9')) { out('\n=== R9'); /* see below */ }
out('\nW19 DONE');

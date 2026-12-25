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
const FYV = (args: string[], cwd?: string): { code: number; text: string } => { const r = fy(TREE, args, undefined, cwd ?? D); return { code: r.code, text: (r.out + r.err).replace(/\s+/g, ' ').trim() }; };
const D = join(U, 'wd');
const step = (label: string, args: string[], cwd?: string, max = 420): string => { const r = FYV(args, cwd); out(`  ${label}: rc=${r.code} ${r.text.slice(0, max)}`); return r.text; };
const up = await startDaemon('c1', TREE); out(`daemon ready=${up.ready}`); if (!up.ready) process.exit(2);
mkdirSync(D, { recursive: true });
for (const c of ['git init -q -b main', 'git config user.email t@example.invalid', 'git config user.name t', 'echo base > base.txt', 'git add base.txt', 'git commit -qm base']) execSync(c, { cwd: D, stdio: 'ignore' });
writeFileSync(join(U, 'plan.md'), '## Goal\nMake one file.\n## Done when\n- G1: the file is there\n## Built check\n- run: test -f made.txt (proves G1)\n');
out(`plugin on board: ${FYV(['plugin', 'on', 'board']).text.slice(0, 80)}`);
await stopDaemon('SIGTERM'); const up2 = await startDaemon('c2', TREE); out(`restarted ready=${up2.ready}`); await sleep(4000);
out(`runtime link: ${FYV(['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']).text.slice(0, 70)}`); await sleep(3000);
const R = 'cc-host';
const cfgDir = join(HOME, 'config'); mkdirSync(cfgDir, { recursive: true });
const dispatch = (v: 'on' | 'off'): void => { writeFileSync(join(cfgDir, 'board.yaml'), `work:\n  capacity:\n    defaultProject: { maxRunning: 2 }\n  dispatch: ${v}\n`); };
dispatch('off'); await sleep(4000);
step('config status', ['config', 'status'], undefined, 600);
const pa = step('project add', ['project', 'add', D]); const PROJN = (pa.match(/(?:project|board)\s+"?([\w.-]+)"?/i) ?? [])[1] ?? '';
step('project list', ['project', 'list'], undefined, 400);
step('board status', ['board', 'status'], undefined, 400);
step('start --help', ['start', '--help'], undefined, 700);
const sess = (txt: string): string => (txt.match(/\bmy[0-9a-z]{6}-[0-9a-f]{8}\b/) ?? [''])[0];
const mkHolder = (n: number): { task: string; ferret: string } => {
  const s = step(`start Holder ${n}`, ['start', 'wait', '--agent', R, '--name', `Holder ${n}`, '--detach']); const ferret = sess(s);
  const t = step(`task new Holder ${n}`, ['task', 'new', '--title', `Holder ${n}`, '--kind', 'chore', '--ask', 'hold a place', '--ask-source', 'made-up', '--project', PROJN, '--public', '--new']); const task = (t.match(/&?([CF]\d+) created/) ?? ['', ''])[1] as string;
  step('triage', ['task', 'triage', task, '--kind', 'make', '--size', 'tiny', '--risk', 'low']); step('stage spec', ['task', 'stage', task, 'spec', '--reason', 'walk']);
  step('spec', ['task', 'spec', task, '--file', join(U, 'plan.md')]); step('approve', ['task', 'approve', task]); step('assign', ['task', 'assign', task, ferret]);
  return { task, ferret };
};
const h1 = mkHolder(1); await sleep(5000); const h2 = mkHolder(2); await sleep(5000);
step('board plan', ['board', 'plan'], undefined, 600);
out('W33 SETUP DONE');

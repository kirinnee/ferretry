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

prepWorld(); rmSync(claudeFile, { force: true });
for (const d of [USER_HOME, join(USER_HOME, '.claude')]) chmodSync(d, 0o700);
setNum(42, 11, 37); mode('ok');
const up = await startDaemon('c1', TREE); out(`daemon ready=${up.ready}`); await sleep(4000);
writeClaude(Date.now() + 8 * 3600_000); writeLogin('mine', 'claude-code'); await sleep(20_000);
out(`runtime link: ${fyOut(['runtime', 'link', 'claude-code', '--yes', '--name', 'cc-host']).slice(0, 100)}`); await sleep(3000);
const rec = (l: string): string => `${l}: ${fyOut(['recommend']).slice(0, 900)}`;
out('=== ROW 8 extra: where the held-back shows (fy recommend, the runtime picker route)');
out(`  ${rec('BEFORE (42%)')}`);
setNum(100, 40, 70, 2); last = count();
out(`  Check now: ${fyOut(['login', 'check', 'mine']).slice(0, 160)}`);
out(`  ${delta('after Check now')}`);
out(`  ${rec('AT 100%')}`);
out(`  runtimes at 100%: ${fyOut(['runtime', 'ls']).slice(0, 300)}`);
for (const route of ['/v1/runtimes', '/v1/logins']) { const r = await call('GET', route); const hits = (r.text.match(/"[a-zA-Z]*(exhaust|limit|held|rest|grey|gray|blocked|unavailable)[a-zA-Z]*":[^,}]{0,60}/gi) ?? []).slice(0, 8); out(`  ${route}: HTTP ${r.status}; words about limits: ${hits.join(' | ') || 'none'}`); }
await sleep(150_000);
out(`  ${rec('150 s later (reset passed)')}`);
out(`  ${delta('150 s later, no press')}`);
out('W4804C DONE');

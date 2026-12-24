/**
 * h4627.ts — PR 4627: a linked Codex runtime typed in a terminal. A real daemon (the compiled build in UT_CBIN), `fy runtime link codex`, then the PUBLISHED wrapper
 * run BY HAND the way a person types it (no FY_HOME, no CODEX_HOME): with a stand-in `codex` that says where it runs, and with the REAL pinned Codex (made-up auth file).
 * Made-up values only; the real `~/.codex` of nobody is touched (HOME is the throwaway userhome).
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, HOME, USER_HOME, call, fy, prepWorld, say, sleep, startDaemon, stopDaemon, U } from './lib.ts';

const TREE = process.env.UT_TREE_KEY ?? 'f5-base';
const out = (l = ''): void => console.log(l);
const realCodex = process.env.CODEX_SIT_BINARY ?? join(process.env.HOME ?? '', '.cache/ferretry/codex/0.170.0/codex');
const digest = (root: string): Map<string, string> => {
  const m = new Map<string, string>();
  const rec = (d: string): void => {
    let es: import('node:fs').Dirent[] = [];
    try { es = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const p = join(d, e.name);
      if (/\.(sock|pid|log|lock)$/.test(e.name)) continue;
      const k = p.slice(root.length);
      if (e.isSymbolicLink()) m.set(k, 'link->' + readlinkSync(p));
      else if (e.isDirectory()) rec(p);
      else if (e.isFile()) { try { m.set(k, createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 10)); } catch { /* gone */ } }
    }
  };
  rec(root);
  return m;
};
const diff = (a: Map<string, string>, b: Map<string, string>): string => {
  const ch: string[] = [], ad: string[] = [], rm: string[] = [];
  for (const [k, v] of b) { if (!a.has(k)) ad.push(k); else if (a.get(k) !== v) ch.push(k); }
  for (const k of a.keys()) if (!b.has(k)) rm.push(k);
  return `changed ${ch.length} ${ch.slice(0, 6).join(' , ')} | added ${ad.length} ${ad.slice(0, 6).join(' , ')} | removed ${rm.length} ${rm.slice(0, 6).join(' , ')}`;
};
const person = (input: string | undefined, ...args: string[]) => Bun.spawnSync(args, { env: { HOME: USER_HOME, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TERM: 'xterm-256color' }, stdin: input === undefined ? 'ignore' : Buffer.from(input), stdout: 'pipe', stderr: 'pipe', cwd: USER_HOME });
const say2 = (label: string, r: ReturnType<typeof person>): void => out(`  [${label}] exit ${r.exitCode}; stdout: ${r.stdout.toString().replace(/\s+/g, ' ').slice(0, 400)}; stderr: ${r.stderr.toString().replace(/\s+/g, ' ').slice(0, 500)}`);
const homesOf = (): string[] => { try { return readdirSync(join(HOME, 'fleet/homes')); } catch { return []; } };
prepWorld();
try { Bun.spawnSync(['ln', '-sfn', realCodex, join(BIN, 'codex')]); } catch { /* none */ }
out(`##### H4627 build ${(process.env.UT_CBIN as string).split('/').pop()}; real Codex ${realCodex}`);
const up = await startDaemon('h4627', TREE);
out(`daemon ready=${up.ready}`);
const own = join(USER_HOME, '.codex');
const bin = join(HOME, 'fleet/bin');
const w = join(bin, 'codex-default');
const sha = (p: string): string => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 10) : '(none)');
const link = (): void => {
  const l1 = fy(TREE, ['runtime', 'link', 'codex', '--yes', '--name', 'codex-default']);
  out(`  fy runtime link codex -> exit ${l1.code}: ${(l1.out + l1.err).replace(/\s+/g, ' ').slice(0, 160)}`);
  const l2 = fy(TREE, ['runtime', 'link', 'claude', '--yes', '--name', 'claude-default']);
  out(`  fy runtime link claude -> exit ${l2.code}: ${(l2.out + l2.err).replace(/\s+/g, ' ').slice(0, 120)}`);
};
const walkOnce = async (tag: string): Promise<void> => {
  const beforeFleet = digest(join(HOME, 'fleet')); const beforeOwn = digest(own);
  const claudeBefore = digest(join(HOME, 'fleet')); void claudeBefore;
  out(`  ~/.codex exists after publishing (before any run): ${existsSync(own)}; wrappers: ${existsSync(bin) ? readdirSync(bin).join(', ') : '(no folder)'}; runtime homes: ${homesOf().length}`);
  say2(`${tag}: wrapper typed by hand, real Codex --version`, person(undefined, w, '--version'));
  say2(`${tag}: wrapper typed by hand, real Codex login status`, person(undefined, w, 'login', 'status'));
  for (const h of homesOf()) { const a = join(HOME, 'fleet/homes', h, 'auth.json'); let lk = '(none)'; try { lk = lstatSync(a).isSymbolicLink() ? 'link -> ' + readlinkSync(a) : 'a plain file'; } catch { /* none */ } out(`  runtime home ${h.slice(0, 8)}: auth.json is ${lk}`); }
  const afterFleet = digest(join(HOME, 'fleet'));
  out(`  the daemon's fleet folder, before -> after the two runs: ${diff(beforeFleet, afterFleet)}`);
  out(`  ~/.codex before -> after: ${diff(beforeOwn, digest(own))}; auth.json sha ${sha(join(own, 'auth.json'))}`);
};
out('\n=== SCENARIO A: signed in as the person (a made-up API key in ~/.codex/auth.json)');
mkdirSync(own, { recursive: true });
writeFileSync(join(own, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-made-up-0000000000000000' }) + '\n');
const authA = sha(join(own, 'auth.json'));
link(); await call('POST', '/v1/config/confirm', {}).catch(() => undefined); await sleep(2500);
await walkOnce('A');
out(`  ~/.codex/auth.json sha at the start ${authA}, now ${sha(join(own, 'auth.json'))}; the claude wrapper still there: ${existsSync(join(bin, 'claude-default'))}`);
out('\n=== SCENARIO B: Codex installed but never started (no ~/.codex), linked beside a Claude login; then the first sign-in by hand');
for (const n of ['codex-default', 'claude-default']) { const r = fy(TREE, ['runtime', 'rm', n, '--yes']); out(`  runtime rm ${n} -> ${r.code}`); }
Bun.spawnSync(['rm', '-rf', own]);
await sleep(1500);
link(); await call('POST', '/v1/config/confirm', {}).catch(() => undefined); await sleep(2500);
await walkOnce('B');
say2('B: sign-in by hand through the wrapper (codex login --with-api-key, a made-up key on stdin)', person('sk-made-up-1111111111111111\n', w, 'login', '--with-api-key'));
out(`  ~/.codex exists now: ${existsSync(own)}; ~/.codex/auth.json: ${existsSync(join(own, 'auth.json')) ? 'present, ' + (lstatSync(join(own, 'auth.json')).isSymbolicLink() ? 'a link' : 'a plain file') + ', sha ' + sha(join(own, 'auth.json')) : 'none'}`);
say2('B: login status afterwards', person(undefined, w, 'login', 'status'));
out('\nH4627 DONE');
await stopDaemon('SIGTERM').catch(() => undefined);
void say; void U;
process.exit(0);

/**
 * h4627.ts — PR 4627: a linked Codex runtime typed in a terminal. A real daemon (the compiled build in UT_CBIN), `fy runtime link codex`, then the PUBLISHED wrapper
 * run BY HAND the way a person types it (no FY_HOME, no CODEX_HOME): with a stand-in `codex` that says where it runs, and with the REAL pinned Codex (made-up auth file).
 * Made-up values only; the real `~/.codex` of nobody is touched (HOME is the throwaway userhome).
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync, chmodSync } from 'node:fs';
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
const person = (...args: string[]) => Bun.spawnSync(args, { env: { HOME: USER_HOME, PATH: (process.env.H_PATH ?? '/usr/bin:/bin'), LANG: 'C.UTF-8', TERM: 'xterm-256color' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', cwd: USER_HOME });
const say2 = (label: string, r: ReturnType<typeof person>): void => out(`  [${label}] exit ${r.exitCode}; stdout: ${r.stdout.toString().replace(/\s+/g, ' ').slice(0, 500)}; stderr: ${r.stderr.toString().replace(/\s+/g, ' ').slice(0, 500)}`);

prepWorld();
try { Bun.spawnSync(['ln', '-sfn', realCodex, join(BIN, 'codex')]); } catch { /* none */ }
out(`##### H4627 build ${(process.env.UT_CBIN as string).split('/').pop()}; real Codex ${realCodex}`);
const up = await startDaemon('h4627', TREE);
out(`daemon ready=${up.ready}`);
// a stand-in codex that says where it runs
const standin = join(U, 'standin-bin'); mkdirSync(standin, { recursive: true });
writeFileSync(join(standin, 'codex'), '#!/bin/sh\necho "STANDIN-CODEX args=$* CODEX_HOME=${CODEX_HOME:-unset} HOME=$HOME"\nif [ -e "${CODEX_HOME:-/nonexistent}/auth.json" ]; then echo "auth.json -> $(readlink "$CODEX_HOME/auth.json" 2>/dev/null || echo "(a plain file)")"; echo "auth content: $(cat "$CODEX_HOME/auth.json" 2>/dev/null | head -c 80)"; else echo "no auth.json in $CODEX_HOME"; fi\n');
chmodSync(join(standin, 'codex'), 0o755);
const realDir = join(U, 'real-codex-bin'); mkdirSync(realDir, { recursive: true });
try { Bun.spawnSync(['ln', '-sf', realCodex, join(realDir, 'codex')]); } catch { /* none */ }

for (const scenario of ['A signed in (a ~/.codex/auth.json exists)', 'B never started (no ~/.codex)'] as const) {
  const A = scenario.startsWith('A');
  out(`\n=== SCENARIO ${scenario}`);
  const own = join(USER_HOME, '.codex');
  if (A) { mkdirSync(own, { recursive: true }); writeFileSync(join(own, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: 'made-up', access_token: 'made-up-access', refresh_token: 'made-up-refresh', account_id: 'made-up-account' } }) + '\n'); }
  else { for (const f of ['auth.json', 'config.toml']) { try { Bun.spawnSync(['rm', '-f', join(own, f)]); } catch { /* none */ } } try { Bun.spawnSync(['rm', '-rf', own]); } catch { /* none */ } }
  const authBefore = A ? createHash('sha256').update(readFileSync(join(own, 'auth.json'))).digest('hex').slice(0, 10) : '(none)';
  const name = A ? 'codex-default' : 'codex-b';
  const l1 = fy(TREE, ['runtime', 'link', 'codex', '--yes', '--name', name]);
  out(`  fy runtime link codex --name ${name} -> exit ${l1.code}: ${(l1.out + l1.err).replace(/\s+/g, ' ').slice(0, 300)}`);
  const l2 = fy(TREE, ['runtime', 'link', 'claude', '--yes', '--name', A ? 'claude-default' : 'claude-b']);
  out(`  fy runtime link claude -> exit ${l2.code}: ${(l2.out + l2.err).replace(/\s+/g, ' ').slice(0, 200)}`);
  await call('POST', '/v1/config/confirm', {}).catch(() => undefined);
  await sleep(2500);
  out(`  ~/.codex exists after publishing: ${existsSync(own)}`);
  const bin = join(HOME, 'fleet/bin');
  out(`  published wrappers in ${bin}: ${existsSync(bin) ? readdirSync(bin).join(', ') : '(no folder)'}`);
  const w = join(bin, name);
  out(`  wrapper present: ${existsSync(w)}`);
  const before = digest(join(HOME, 'fleet'));
  const beforeUser = digest(USER_HOME);
  say2('stand-in codex via the wrapper (typed by hand, no FY_HOME, no CODEX_HOME)', person(w, 'made-up-arg'));
  process.env.H_PATH = standin + ':/usr/bin:/bin';
  say2('same with the stand-in codex first on PATH', person(w, 'made-up-arg'));
  process.env.H_PATH = realDir + ':/usr/bin:/bin';
  say2('REAL Codex --version via the wrapper', person(w, '--version'));
  say2('REAL Codex login status via the wrapper', person(w, 'login', 'status'));
  process.env.H_PATH = '/usr/bin:/bin';
  const after = digest(join(HOME, 'fleet'));
  const afterUser = digest(USER_HOME);
  out(`  files in the daemon's fleet folder, before -> after: ${diff(before, after)}`);
  out(`  files in the person's home (~), before -> after: ${diff(beforeUser, afterUser)}`);
  out(`  ~/.codex/auth.json sha before ${authBefore}, after ${existsSync(join(own, 'auth.json')) ? createHash('sha256').update(readFileSync(join(own, 'auth.json'))).digest('hex').slice(0, 10) : '(none)'}`);
  const cl = join(bin, A ? 'claude-default' : 'claude-b');
  out(`  the claude wrapper still there: ${existsSync(cl)}`);
}
out('\nH4627 DONE');
await stopDaemon('SIGTERM').catch(() => undefined);
void say; void lstatSync;
process.exit(0);

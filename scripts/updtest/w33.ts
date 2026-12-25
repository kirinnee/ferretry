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
out('plugin list: ' + FYV(['plugin', 'list']).text.slice(0, 500) + ' || ls: ' + FYV(['plugin', 'ls']).text.slice(0, 300));
const R = 'cc-host'; const RV = 'cc-rev'; mkdirSync(join(HOME, 'config', 'runtimes'), { recursive: true }); writeFileSync(join(HOME, 'config', 'runtimes', 'cc-rev.yaml'), 'login: claude-you\nprofile: claude-starter\nnamedByOwner: true\n'); await sleep(4000); out('runtimes: ' + FYV(['runtime', 'list']).text.slice(0, 300));
const cfgDir = join(HOME, 'config'); mkdirSync(cfgDir, { recursive: true });
const dispatch = (v: 'on' | 'off'): void => { writeFileSync(join(cfgDir, 'board.yaml'), `work:\n  capacity:\n    defaultProject: { maxRunning: 2 }\n  dispatch: ${v}\n`); };
dispatch('off'); await sleep(4000);
step('config status', ['config', 'status'], undefined, 600);
const pa = step('project add', ['project', 'add', D]); const PROJN = 'wd';
step('project list', ['project', 'list'], undefined, 400);
step('board status', ['board', 'status'], undefined, 400);
step('start --help', ['start', '--help'], undefined, 700);
const sess = (txt: string): string => (txt.match(/\bmy[0-9a-z]{6}-[0-9a-f]{8}\b/) ?? [''])[0];
const mkHolder = (n: number): { task: string; ferret: string } => {
  const s = step(`start Holder ${n}`, ['start', 'wait', '--agent', R, '--name', `Holder ${n}`, '--detach']); const ferret = sess(s);
  const t = step(`task new Holder ${n}`, ['task', 'new', '--title', `Holder ${n}`, '--kind', 'chore', '--assignee', ferret, '--ask', 'hold a place', '--ask-source', 'made-up', '--project', PROJN, '--public', '--new']); const task = (t.match(/&?([CF]\d+) created/) ?? ['', ''])[1] as string;
  step('triage', ['task', 'triage', task, '--kind', 'make', '--size', 'tiny', '--risk', 'low']); step('stage spec', ['task', 'stage', task, 'spec', '--reason', 'walk']);
  step('spec', ['task', 'spec', task, '--file', join(U, 'plan.md')]); step('approve', ['task', 'approve', task]); step('assign', ['task', 'assign', task, ferret]);
  return { task, ferret };
};
const h1 = mkHolder(1); await sleep(5000); const h2 = mkHolder(2); await sleep(5000);

const MODE = process.env.UT_MODE ?? 'A';
const quiet = async (): Promise<void> => { const cpus = Number(execSync('nproc').toString().trim()); for (let i = 0; i < 90; i++) { const l1 = Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]); let p = '?'; try { p = (readFileSync('/proc/pressure/cpu', 'utf8').match(/some avg10=([\d.]+)/) ?? [])[1] ?? '?'; } catch { /* none */ } const m = (() => { try { return (readFileSync('/proc/pressure/memory', 'utf8').match(/some avg10=([\d.]+)/) ?? [])[1] ?? '?'; } catch { return '?'; } })(); if (i % 6 === 0) out(`  [quiet check ${i}] load1 ${l1} on ${cpus} cpus (${(l1 / cpus).toFixed(2)} per cpu); cpu stall avg10 ${p}; memory stall ${m}`); if (l1 / cpus < 1.2 && Number(p) < 30 && Number(m) < 5) { out(`  machine quiet enough: load/cpu ${(l1 / cpus).toFixed(2)}, cpu stall ${p}, memory stall ${m}`); return; } await sleep(20_000); } out('  MACHINE NEVER QUIET within 30 min: the daemon may refuse unattended starts ("overloaded")'); };
await quiet();
const endItself = (id: string): string => { const hit: string[] = []; for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) { try { const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); if (env.includes(`FY_SESSION_ID=${id}`) && /\/bin\/claude/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')) && /^(sh|dash|bash|claude)$/.test(readFileSync(`/proc/${pid}/comm`, 'utf8').trim())) { process.kill(Number(pid), 'SIGTERM'); hit.push(pid); } } catch { /* gone */ } } return `ended program pids ${hit.join(',') || 'none found'}`; };
const known = new Set<string>([h1.ferret, h2.ferret]);
const roleIds = (task: string, role: string): string[] => { const tx = FYV(['round', 'show', task]).text; const m = new RegExp(role + ' (my[0-9a-z]{6}-[0-9a-f]{8})', 'g'); return [...tx.matchAll(m)].map(x => x[1] as string); };
const waitRole = async (task: string, role: string, maxS = 120): Promise<string[]> => { for (let i = 0; i < maxS / 5; i++) { const ids = roleIds(task, role); if (ids.length > 0) return ids; await sleep(5000); } return []; };
const live = async (): Promise<string> => { const r = await call('GET', '/v1/ferrets'); const arr = (Array.isArray(r.json) ? r.json : (r.json?.ferrets ?? r.json?.sessions ?? [])) as Record<string, unknown>[]; return arr.map(x => `${String(x.id).slice(0, 12)}:${String(x.role ?? '?')}:${String(x.name ?? '').slice(0, 14)}:${String(x.state ?? '?')}`).join(' | '); };
const newOnes = async (): Promise<{ id: string; role: string; name: string; state: string }[]> => { const r = await call('GET', '/v1/ferrets'); const arr = (Array.isArray(r.json) ? r.json : (r.json?.ferrets ?? r.json?.sessions ?? [])) as Record<string, unknown>[]; return arr.map(x => ({ id: String(x.id), role: String(x.role ?? ''), name: String(x.name ?? ''), state: String(x.state ?? '') })).filter(x => !known.has(x.id)); };
const mkTask = (n: string, title: string, lead = true): { task: string; lead: string } => {
  const s = lead ? step(`start lead of ${n}`, ['start', 'wait', '--agent', R, '--name', `Lead ${n}`, '--detach']) : ''; const ld = lead ? sess(s) : '';
  const tx = step(`task new ${n}`, ['task', 'new', '--title', title, '--kind', 'chore', '--assignee', ld, '--ask', 'make one file', '--ask-source', 'made-up', '--project', PROJN, '--public', '--new']); const task = (tx.match(/&?([CF]\d+) created/) ?? ['', ''])[1] as string;
  step('triage', ['task', 'triage', task, '--kind', 'make', '--size', 'tiny', '--risk', 'low']); step('stage spec', ['task', 'stage', task, 'spec', '--reason', 'walk']);
  step('spec', ['task', 'spec', task, '--file', join(U, 'plan.md')]); step('approve', ['task', 'approve', task]); if (lead) step('assign', ['task', 'assign', task, ld]);
  step('task show', ['task', 'show', task], undefined, 380); return { task, lead: ld };
};
step('board plan', ['board', 'plan'], undefined, 600);
if (process.env.UT_DISPATCH === 'on') { dispatch('on'); await sleep(5000); const FYBIN = join(process.env.UT_CBIN as string, 'fy'); out('  dispatch on written; config status: ' + FYV(['config', 'status']).text.slice(0, 400)); const c = FYV(['config', 'confirm']); out('  config confirm (list): ' + c.text.slice(0, 300)); const r = Bun.spawnSync(['script', '-qec', FYBIN + ' config confirm board.yaml', '/dev/null'], { env: { ...process.env, ...envFor(), PATH: process.env.PATH ?? '' }, cwd: D, stdin: new TextEncoder().encode('y\n'), stdout: 'pipe', stderr: 'pipe' }); out('  confirm by script: ' + (r.stdout.toString() + r.stderr.toString()).replace(/\s+/g, ' ').slice(0, 300)); await sleep(3000); out('  config show board.yaml: ' + FYV(['config', 'show', 'board.yaml']).text.slice(0, 400)); out('  config status after: ' + FYV(['config', 'status']).text.slice(0, 300)); }
out('\n=== setup of F3 (the task with the plan)'); const F3 = mkTask('3', 'Third task'); step('daemon load hold now', ['status'], undefined, 200);
known.add(F3.lead);
if (MODE === 'A') {
  out('\n=== ROW 6 counter first: a waiting task WITHOUT rounds, places taken'); const F4 = mkTask('4', 'Waiting task without rounds'); known.add(F4.lead);
  out('\n=== ROW 2: round start, one reviewer'); step('round start', ['round', 'start', F3.task, '--folder', D, '--builder', R, '--reviewer', RV, '--lead', F3.lead], undefined, 600); out('  builder after start: ' + (await waitRole(F3.task, 'builder')).join(','));
  out('  new ferrets: ' + (await newOnes()).map(x => `${x.id.slice(0, 12)}:${x.role}:${x.name}:${x.state}`).join(' | '));
  step('round status', ['round', 'status', F3.task]); step('round show', ['round', 'show', F3.task], undefined, 500);
  out('\n=== ROW 2b: halt --all while the builder is live'); step('loop halt --all', ['loop', 'halt', '--all']);
  out('\n=== ROW 3: the builder leaves a commit and ends; the task own ferret ends; wait two board looks');
  execSync('touch made.txt && git add made.txt && git commit -qm made', { cwd: D, stdio: 'ignore' });
  const bIds = roleIds(F3.task, 'builder'); out('  builders found (from round show): ' + bIds.map(b => b.slice(0, 12)).join(',') + '; ' + bIds.map(b => endItself(b)).join(' ; '));
  out('  end F3 lead: ' + endItself(F3.lead)); await sleep(100_000);
  step('round status', ['round', 'status', F3.task]); step('round show', ['round', 'show', F3.task], undefined, 500); const ts = FYV(['task', 'show', F3.task]).text; out(`  F3 stage text: ${(ts.match(/lane \w+|stage \w+/i) ?? ['?'])[0]}; notes 'the reviewer waits to start': ${(ts.match(/the reviewer waits to start/g) ?? []).length}; tail: ${ts.slice(-420)}`);
  const stg = (id: string): string => { try { const j = JSON.parse(fy(TREE, ['task', 'show', id, '--json']).out) as Record<string, any>; const w = (j.work ?? j.task?.work ?? {}) as Record<string, unknown>; return `work.stage=${String(w.stage ?? j.stage ?? '?')} lane=${String(j.lane ?? j.task?.lane ?? '?')}`; } catch (e) { return 'json unreadable: ' + String(e).slice(0, 60) + ' :: ' + fy(TREE, ['task', 'show', id, '--json']).out.slice(0, 160); } };
  out('  STAGE (yaml) F3 after the wait: ' + stg(F3.task) + ' ;; F4 (no rounds): ' + stg(F4.task));
  out('  F4 (no rounds) after the wait: ' + (FYV(['task', 'show', F4.task]).text.match(/lane \w+/i) ?? ['?'])[0] + ' :: ' + FYV(['task', 'show', F4.task]).text.slice(0, 200));
  out('  ferrets now: ' + (await newOnes()).map(x => `${x.id.slice(0, 12)}:${x.role}:${x.state}`).join(' | '));
  out('\n=== ROW 4: daemon restart once, still active; then halt --clear: exactly ONE reviewer within ~15 s'); await stopDaemon('SIGTERM'); const up3 = await startDaemon('c3', TREE); out('  daemon restarted ready=' + up3.ready); await sleep(20_000);
  step('round status after restart', ['round', 'status', F3.task]); const before = (await newOnes()).length;
  step('loop halt --clear', ['loop', 'halt', '--clear']); await sleep(15_000);
  const after = await newOnes(); out('  new ferrets after clear: ' + after.map(x => `${x.id.slice(0, 12)}:${x.role}:${x.state}`).join(' | ') + `; count ${before} -> ${after.length}`);
  await sleep(30_000); out('  30 s later: ' + (await newOnes()).map(x => `${x.role}:${x.state}`).join(' | ')); step('round show', ['round', 'show', F3.task], undefined, 500); step('fy ps', ['ps'], undefined, 700);
}
if (MODE === 'C') {
  out('\n=== ROW 8: round active, builder live; kill -9 the daemon AND end the builder WITHOUT a commit; start the daemon');
  step('round start', ['round', 'start', F3.task, '--folder', D, '--builder', R, '--reviewer', RV, '--lead', F3.lead], undefined, 600); const builders = (await waitRole(F3.task, 'builder')).map(id => ({ id })); out('  builders: ' + builders.map(b => b.id.slice(0, 12)).join(','));
  const k = await stopDaemon('SIGKILL'); out('  daemon killed hard: pid ' + k.pid + ' exited=' + k.exited); out('  ' + builders.map(b => endItself(b.id)).join(' ; '));
  const u = await startDaemon('c8', TREE); out('  daemon back ready=' + u.ready); 
  for (const s of [20, 40, 60, 90]) { await sleep((s === 20 ? 20 : 20) * 1000); const nn = await newOnes(); out(`  +${s} s: ferrets ${nn.map(x => `${x.role}:${x.state}`).join(' | ')}; round: ${FYV(['round', 'status', F3.task]).text.slice(0, 160)}`); }
  const ts = FYV(['task', 'show', F3.task]).text; out('  F3 history tail: ' + ts.slice(-600)); step('round show', ['round', 'show', F3.task], undefined, 600);
  const b2 = roleIds(F3.task, 'builder').filter(id => !builders.some(b => b.id === id)).map(id => ({ id })); out('  second builders live: ' + b2.map(x => x.id.slice(0, 12)).join(',') + '; ' + b2.map(b => endItself(b.id)).join(' ; ')); await sleep(90_000);
  step('round status', ['round', 'status', F3.task]); step('round show', ['round', 'show', F3.task], undefined, 600); out('  agenda: ' + FYV(['agenda']).text.slice(0, 500));
}
out('W33 DONE');

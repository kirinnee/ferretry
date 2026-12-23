/** His two hooks in a real ferret on the real Claude Code. Throwaway: args = <run folder> <tree> <claude binary>. */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [run, TREE, CLAUDE] = process.argv.slice(2) as [string, string, string]; const X = process.env.XS!; const here = import.meta.dir;
for (const d of ['home/.local/bin', 'home/p/tools', 'home/.claude/hooks', 'h', 't', 'said']) mkdirSync(`${run}/${d}`, { recursive: true });
symlinkSync(CLAUDE, `${run}/home/.local/bin/claude`);
for (const f of ['direnv-env-hook.sh', 'direnv-env.rc']) cpSync(`${here}/zz-${f}`, `${run}/home/.claude/hooks/${f}`);
const script = (at: string, body: string) => { writeFileSync(at, `#!/bin/bash\n${body}\n`); chmodSync(at, 0o755); };
script(`${run}/home/p/tools/projecttool`, 'echo "the project tool works"'); writeFileSync(`${run}/home/p/.envrc`, 'PATH_add tools\n');
// stand-ins, never the real programs
mkdirSync(`${run}/bin`); for (const t of ['bash', 'git', 'tmux', 'direnv']) symlinkSync(`${X}/bin/${t}`, `${run}/bin/${t}`);
script(`${run}/bin/loctl`, `[ "$1" = hook-check ] || exit 0; in=$(cat); echo asked >>${run}/said/loctl; case "$in" in *'"command":"kubectl'*) echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Liftoff is locked: use loctl kubectl instead."}}';; esac; exit 0`);
script(`${run}/bin/kubectl`, `echo ran >>${run}/said/kubectl; echo "pod/one Running"`);
script(`${run}/bin/curl`, `echo called >>${run}/said/curl; c=$(cat); printf '%s\\n' "$c" | grep -o 'kind[^,}]*' | tr -d '\\\\" ' >>${run}/said/curl; printf '%s\\n' "$c" | ${X}/bin/curl "$@"`);
const env = { PATH: `${run}/bin:/usr/bin:/bin`, HOME: `${run}/home`, FY_HOME: `${run}/h`, FY_PORT: '0', LANG: 'C.UTF-8', TMUX_TMPDIR: `${run}/t`, SHELL: '/bin/bash', TERM: 'xterm-256color', FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_UPDATE_CHECK: 'off', FY_LOCAL_MODELS: 'off' };
console.log('direnv allow', Bun.spawnSync([`${X}/bin/direnv`, 'allow', `${run}/home/p`], { env }).exitCode);
const told = new Set<string>(); const log = Bun.file(`${run}/fyd.log`);
const until = async <T,>(what: string, f: () => T | Promise<T>, ms = 75_000): Promise<NonNullable<T>> => { const end = Date.now() + ms; for (;;) { try { const v = await f(); if (v) return v as NonNullable<T>; } catch {} if (Date.now() > end) throw new Error(`timeout: ${what}`); await Bun.sleep(200); } };
const put = (path: string, text: string) => { mkdirSync(join(`${run}/h/config`, path, '..'), { recursive: true }); writeFileSync(`${run}/h/config/${path}`, text); };
const LOG = `${X}/standin.log`; const mark = () => readFileSync(LOG, 'utf8').length; const since = (n: number) => readFileSync(LOG, 'utf8').slice(n).trim().split('\n').filter(Boolean);
const count = (f: string) => existsSync(`${run}/said/${f}`) ? readFileSync(`${run}/said/${f}`, 'utf8').trim().split('\n').length : 0;
const boot = async () => { const child = Bun.spawn([process.execPath, `${TREE}/packages/core/kernel/host/fyd.ts`], { cwd: run, env, stdout: log, stderr: log }); return child; };
let child = await boot(); let peek: () => Promise<void> = async () => {};
try {
  type Rec = { port: number; pid: number }; const up = async () => { const rec = await until('daemon', () => { const r = JSON.parse(readFileSync(`${run}/h/run/daemon.json`, 'utf8')) as Rec; return r.pid === child.pid ? r : undefined; }); return rec; };
  let rec = await up(); const token = await until('token', () => readFileSync(`${run}/h/state/gate/admin-token`, 'utf8').trim()); await Bun.sleep(2500);
  child.kill('SIGTERM'); await child.exited;
  put('claude-code/settings/mine.yaml', '{ "settings": { "model": "opus[1m]" } }\n'); put('profiles/imported.yaml', 'contents:\n  - settings/mine\n'); put('runtimes/imported.yaml', 'login: own\nprofile: imported\n');
  child = await boot(); rec = await up(); await Bun.sleep(2500);
  const call = async (method: string, path: string, body?: unknown) => { const r = await fetch(`http://127.0.0.1:${rec.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli', ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }) }, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await r.text(); let j: any; try { j = JSON.parse(t); } catch { j = t; } const line = `${method} ${path} ${r.status}`; if (r.status >= 300 && !told.has(line) && told.add(line)) console.log('   ', method, path, r.status, t.slice(0, 330)); return j; };
  await call('POST', '/v1/secrets', { name: 'ANTHROPIC_KEY', value: 'sk-standin-ok' });
  const staged = await call('POST', '/v1/logins/changes', { kind: 'login.add', id: 'own', harness: 'claude-code', store: 'environment', preset: 'anthropic-api-key', env: { ANTHROPIC_API_KEY: '${secret:ANTHROPIC_KEY}', ANTHROPIC_BASE_URL: 'http://127.0.0.1:58417/anthropic' } }); await call('POST', `/v1/logins/changes/${staged.id}/apply`, {});

  const more = await call('POST', '/v1/logins/changes', { kind: 'login.add', id: 'second', harness: 'claude-code', store: 'environment', preset: 'anthropic-api-key', env: { ANTHROPIC_API_KEY: '${secret:ANTHROPIC_KEY}', ANTHROPIC_BASE_URL: 'http://127.0.0.1:58417/anthropic' } }); await call('POST', `/v1/logins/changes/${more.id}/apply`, {});
  const all = await until('runtimes', async () => { const l = (await call('GET', '/v1/runtimes')).runtimes.filter((r: any) => r.launch.available); return l.length >= 2 ? l : undefined; }); await Bun.sleep(3000); console.log('RUNTIMES', JSON.stringify(all.map((r: any) => [r.name, r.harness, r.credential ?? r.login, r.profile])));
  const built = all.find((r: any) => r.name !== 'imported').name as string;
  const ask = async (what: string, id: string | undefined, runtime: string) => { const n = mark(); let ferret = id; if (ferret === undefined) ferret = (await call('POST', '/v1/ferrets', { folder: `${run}/home/p`, mode: 'interactive', prompt: 'RUN: ls', runtime })).id as string; else await call('POST', `/v1/ferrets/${ferret}/send`, { message: 'RUN: ls' }); await until('answer', async () => since(n).some(l => l.startsWith('RESULT')) && (await call('GET', `/v1/ferrets/${ferret}`)).state === 'idle'); console.log(what, '|', since(n).filter(l => l.startsWith('RULES')).at(-1)); return ferret; };
  const before = await call('GET', '/v1/lessons/global'); console.log('EMPTY PAGE READS', JSON.stringify(before).slice(0, 300));
  const old = await ask('1 before, imported profile', undefined, 'imported');
  const wrote = await call('PUT', '/v1/lessons/global', { text: readFileSync(`${here}/zz-rules.md`, 'utf8'), etag: before.etag }); console.log('SAVED', wrote.text?.length, 'letters');
  await ask('2 the same ferret, still running', old, 'imported');
  await ask('3 NEW ferret, imported profile', undefined, 'imported');
  await ask(`4 NEW ferret, built-in profile (${built})`, undefined, built);
  console.log('   is the old one marked as outdated:', JSON.stringify(await call('GET', '/v1/restarts')).slice(0, 400));
  console.log('   restart:', JSON.stringify(await call('POST', '/v1/restarts', { scope: 'ids', ids: [old], when: 'now' })).slice(0, 400)); await Bun.sleep(14_000);
  await ask('5 the old ferret after Restart CLI', old, 'imported');
  await call('POST', `/v1/ferrets/${old}/send`, { message: '/compact' }); await Bun.sleep(12_000); await ask('6 the old ferret after a compaction', old, 'imported');
  console.log('LESSONS DONE');
} catch (e) { await peek().catch(x => console.log('peek', String(x))); console.log('STOPPED', (e as Error).message, '\n', readFileSync(LOG, 'utf8').slice(-2600), '\n', readFileSync(`${run}/fyd.log`, 'utf8').slice(-900)); for (const s of readdirSync(`${run}/t`, { recursive: true, withFileTypes: true })) if (s.isSocket()) { const sock = join(s.parentPath, s.name); const T = `${X}/bin/tmux`; for (const pane of Bun.spawnSync([T, '-S', sock, 'list-panes', '-a', '-F', '#{pane_id} #{pane_current_command} #{pane_dead}'], { env }).stdout.toString().trim().split('\n')) console.log('PANE', pane, '\n', Bun.spawnSync([T, '-S', sock, 'capture-pane', '-p', '-t', pane.split(' ')[0]!], { env }).stdout.toString().replace(/\n+/g, '\n').slice(0, 1500)); } }
for (const s of readdirSync(`${run}/t`, { recursive: true, withFileTypes: true })) if (s.isSocket()) Bun.spawnSync([`${X}/bin/tmux`, '-S', join(s.parentPath, s.name), 'kill-server'], { env });
child.kill('SIGTERM'); await child.exited;

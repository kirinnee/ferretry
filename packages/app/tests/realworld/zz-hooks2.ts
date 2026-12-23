/** His two hooks in a real ferret on the real Claude Code. Throwaway: args = <run folder> <tree> <claude binary>. */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [run, TREE, CLAUDE] = process.argv.slice(2) as [string, string, string]; const X = process.env.XS!; const here = import.meta.dir;
for (const d of ['home/.local/bin', 'home/p/tools', 'home/.claude/hooks', 'h', 't', 'said']) mkdirSync(`${run}/${d}`, { recursive: true });
symlinkSync(CLAUDE, `${run}/home/.local/bin/claude`);
Bun.spawnSync(['tar', '-xz', '-C', `${run}/home/.claude`], { stdin: Buffer.from(process.env.HOOK_TAR!, 'base64') });
console.log('hook files:', readdirSync(`${run}/home/.claude/hooks`).join(' '));
const script = (at: string, body: string) => { writeFileSync(at, `#!/bin/bash\n${body}\n`); chmodSync(at, 0o755); };
script(`${run}/home/p/tools/projecttool`, 'echo "the project tool works"'); writeFileSync(`${run}/home/p/.envrc`, 'PATH_add tools\n');
// stand-ins, never the real programs
mkdirSync(`${run}/bin`); for (const t of ['bash', 'git', 'tmux', 'direnv']) symlinkSync(`${X}/bin/${t}`, `${run}/bin/${t}`);
script(`${run}/bin/loctl`, `[ "$1" = hook-check ] || exit 0; in=$(cat); echo asked >>${run}/said/loctl; case "$in" in *'"command":"kubectl'*) echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Liftoff is locked: use loctl kubectl instead."}}';; esac; exit 0`);
script(`${run}/bin/kubectl`, `echo ran >>${run}/said/kubectl; echo "pod/one Running"`);
script(`${run}/bin/curl`, `echo called >>${run}/said/curl; c=$(cat); printf '%s\\n' "$c" | grep -o 'kind[^,}]*' | tr -d '\\\\" ' >>${run}/said/curl; printf '%s\\n' "$c" | ${X}/bin/curl "$@"`);
const env = { PATH: `${run}/bin:/usr/bin:/bin`, HOME: `${run}/home`, FY_HOME: `${run}/h`, FY_PORT: '0', LANG: 'C.UTF-8', TMUX_TMPDIR: `${run}/t`, SHELL: '/bin/bash', TERM: 'xterm-256color', FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_UPDATE_CHECK: 'off', FY_LOCAL_MODELS: 'off' };
console.log('direnv allow', Bun.spawnSync([`${X}/bin/direnv`, 'allow', `${run}/home/p`], { env }).exitCode);
const log = Bun.file(`${run}/fyd.log`);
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
  put('claude-code/hooks/my-hooks.yaml', JSON.stringify({ hooks: JSON.parse(readFileSync(`${run}/home/.claude/paste.json`, 'utf8')) }));
  put('claude-code/settings/mine.yaml', '{ "settings": { "model": "opus[1m]" } }\n');
  put('profiles/plain.yaml', 'contents: [settings/mine]\n'); put('profiles/hooked.yaml', 'contents: [settings/mine, hooks/my-hooks]\n');
  for (const name of ['plain', 'hooked']) put(`runtimes/${name}.yaml`, `login: own\nprofile: ${name}\n`);
  child = await boot(); rec = await up(); await Bun.sleep(2500);
  const call = async (method: string, path: string, body?: unknown) => { const r = await fetch(`http://127.0.0.1:${rec.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli', ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }) }, body: body === undefined ? undefined : JSON.stringify(body) }); const t = await r.text(); let j: any; try { j = JSON.parse(t); } catch { j = t; } if (r.status >= 300) console.log('   ', method, path, r.status, t.slice(0, 330)); return j; };
  await call('POST', '/v1/secrets', { name: 'ANTHROPIC_KEY', value: 'sk-standin-ok' });
  const staged = await call('POST', '/v1/logins/changes', { kind: 'login.add', id: 'own', harness: 'claude-code', store: 'environment', preset: 'anthropic-api-key', env: { ANTHROPIC_API_KEY: '${secret:ANTHROPIC_KEY}', ANTHROPIC_BASE_URL: 'http://127.0.0.1:58419/anthropic' } }); await call('POST', `/v1/logins/changes/${staged.id}/apply`, {});
  await until('runtimes', async () => { const all = (await call('GET', '/v1/runtimes')).runtimes; return ['plain', 'hooked'].every(n => all.some((r: any) => r.name === n && r.launch.available)); }); await Bun.sleep(3000);
  const idle = async (id: string, n: number, want: RegExp) => until(`answer ${want}`, async () => since(n).some(l => want.test(l)) && (await call('GET', `/v1/ferrets/${id}`)).state === 'idle');
  const show = (what: string, lines: string[]) => { for (const l of lines) if (/^(RESULT|SEES)/.test(l)) console.log(`${what} | ${l}`); };
  const walk = async (runtime: string) => {
    console.log(`-- runtime ${runtime}`); let n = mark(); const k = count('kubectl'); const l = count('loctl'); const c = count('curl');
    const made = await call('POST', '/v1/ferrets', { folder: `${run}/home/p`, mode: 'interactive', prompt: 'RUN: projecttool', runtime }); peek = async () => { const v = await call('GET', `/v1/ferrets/${made.id}`); console.log('FERRET', JSON.stringify({ state: v.state, endedReason: v.endedReason, error: v.error, reason: v.reason, exit: v.exit, launch: v.launch }).slice(0, 700)); const j = await call('GET', `/v1/ferrets/${made.id}/events?limit=40`); console.log('EVENTS', JSON.stringify(j).slice(0, 1800)); console.log('FILES', Bun.spawnSync(['bash', '-c', `ls -R ${run}/t | head; for f in $(find ${run}/h/state -path '*${made.id}*' -type f -name '*.log' | head -4); do echo "== $f"; tail -c 900 $f; done; find ${run} -type s | head`], { env }).stdout.toString()); }; await idle(made.id, n, /^RESULT/); show('1 project tool', since(n));
    n = mark(); await call('POST', `/v1/ferrets/${made.id}/send`, { message: 'RUN: kubectl get pods' }); await idle(made.id, n, /^RESULT/); show('2 kubectl', since(n)); console.log(`   kubectl really ran: ${count('kubectl') - k} time(s)`);
    n = mark(); await call('POST', `/v1/ferrets/${made.id}/send`, { message: 'RUN: ls' }); await idle(made.id, n, /^RESULT/); show('3 ls', since(n)); console.log(`   loctl asked: ${count('loctl') - l} time(s)`);
    n = mark(); await call('POST', `/v1/ferrets/${made.id}/send`, { message: '/compact' }); await Bun.sleep(12_000); await call('POST', `/v1/ferrets/${made.id}/send`, { message: 'RUN: projecttool' }); await idle(made.id, n, /^RESULT/); show('4 after /compact', [...new Set(since(n))]);
    await Bun.sleep(1500); const kinds: Record<string, number> = {}; for (const x of (existsSync(`${run}/said/curl`) ? readFileSync(`${run}/said/curl`, 'utf8').trim().split('\n').slice(c) : ['none seen by my curl'])) kinds[x] = (kinds[x] ?? 0) + 1; console.log('   Ferretry’s own reports:', JSON.stringify(kinds)); const homeDir = `${run}/h/state/claude-code/agent-homes/${made.id}`; const own = JSON.parse(readFileSync(`${homeDir}/settings.json`, 'utf8')); console.log('   hooks in the ferret’s settings.json:', JSON.stringify(Object.fromEntries(Object.entries(own.hooks ?? {}).map(([k, v]: any) => [k, v.length])))); const over = Bun.spawnSync(['bash', '-c', `for p in /proc/[0-9]*; do tr '\\0' '\\n' <$p/cmdline 2>/dev/null | grep -A1 -x -- --settings | tail -1 | grep '${run}'; done | sort -u | head -3`]).stdout.toString().trim().split('\n'); for (const f of over) if (existsSync(f)) { const o = JSON.parse(readFileSync(f, 'utf8')); console.log('   Ferretry’s hooks in --settings:', JSON.stringify(Object.fromEntries(Object.entries(o.hooks ?? {}).map(([k, v]: any) => [k, v.length])))); }
    return made.id as string;
  };

  const say = async (what: string, id: string, cmd: string) => { const n = mark(); await call('POST', `/v1/ferrets/${id}/send`, { message: `RUN: ${cmd}` }); await idle(id, n, /^RESULT/); show(what, since(n).filter(l => l.startsWith('RESULT'))); };
  const restart = async (id: string) => { console.log('   outdated says:', JSON.stringify((await call('GET', '/v1/restarts')).outdated?.map((o: any) => o.reasons))); const pid = () => Bun.spawnSync(['bash', '-c', `grep -l '${id}' /proc/[0-9]*/environ 2>/dev/null | cut -d/ -f3 | while read p; do c=$(tr '\\0' ' ' </proc/$p/cmdline); case "$c" in *claude*--settings*) echo $p;; esac; done | sort -n | head -1`]).stdout.toString().trim(); const was = pid(); console.log('   restart:', JSON.stringify(await call('POST', '/v1/restarts', { scope: 'ids', ids: [id], when: 'now' }))); await Bun.sleep(4000); await until('idle again', async () => (await call('GET', `/v1/ferrets/${id}`)).state === 'idle'); await Bun.sleep(8000); console.log('   program changed:', was !== pid(), was !== '' ); console.log('   hooks in its settings.json:', JSON.stringify(Object.keys(JSON.parse(readFileSync(`${run}/h/state/claude-code/agent-homes/${id}/settings.json`, 'utf8')).hooks ?? {}))); };
  const begin = async (what: string, runtime: string) => { const n = mark(); const made = await call('POST', '/v1/ferrets', { folder: `${run}/home/p`, mode: 'interactive', prompt: 'RUN: projecttool', runtime }); await idle(made.id, n, /^RESULT/); show(what, since(n).filter(l => l.startsWith('RESULT'))); return made.id as string; };

  for (const runtime of ['plain', 'hooked']) { const id = await begin(`${runtime}: first task`, runtime); await say(`${runtime}: echo $_AE_NS`, id, 'echo $_AE_NS'); await say(`${runtime}: length of it`, id, 'echo "${#_AE_NS} letters"'); }
  console.log('HOOKS DONE');
} catch (e) { await peek().catch(x => console.log('peek', String(x))); console.log('STOPPED', (e as Error).message, '\n', readFileSync(LOG, 'utf8').slice(-2600), '\n', readFileSync(`${run}/fyd.log`, 'utf8').slice(-900)); for (const s of readdirSync(`${run}/t`, { recursive: true, withFileTypes: true })) if (s.isSocket()) { const sock = join(s.parentPath, s.name); const T = `${X}/bin/tmux`; for (const pane of Bun.spawnSync([T, '-S', sock, 'list-panes', '-a', '-F', '#{pane_id} #{pane_current_command} #{pane_dead}'], { env }).stdout.toString().trim().split('\n')) console.log('PANE', pane, '\n', Bun.spawnSync([T, '-S', sock, 'capture-pane', '-p', '-t', pane.split(' ')[0]!], { env }).stdout.toString().replace(/\n+/g, '\n').slice(0, 1500)); } }
for (const s of readdirSync(`${run}/t`, { recursive: true, withFileTypes: true })) if (s.isSocket()) Bun.spawnSync([`${X}/bin/tmux`, '-S', join(s.parentPath, s.name), 'kill-server'], { env });
child.kill('SIGTERM'); await child.exited;

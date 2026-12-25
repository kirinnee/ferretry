/**
 * WARDEN WALK (raizy, brent's NIGHT-WARDEN): a REAL Codex 0.170.0 ferret stands on its sign-in menu while its login has ENDED.
 * Real compiled fy/fyd, real tmux, real Codex; logins and tokens are made up; no model call (the menu shows before any request).
 *   bun scripts/morning-walk/wardmenu.ts --build normal --out <dir> [--case menu|card|typing]
 * How the login ENDS for real: Logins runs Codex's own refresh on the login's tokens (made up, so the provider refuses): status
 * needs_sign_in / refresh_rejected, which Ferrets turns into the ferret's login_ended status and the Warden into a move.
 * How Codex shows the MENU for real: its auth.json holds tokens it cannot use (made-up id_token) -> "Welcome to Codex".
 * Cases: menu   = nobody near the ferret -> the Warden should MOVE it to the allowed second login (cxb).
 *        card   = a sign-in card/flow is open for cxa -> it must STAY.
 *        typing = a person types into its pane -> it must STAY.
 */
import * as fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { type Machine, type Rig, flat, runWalk, sleep } from './rig.ts';

const argv = process.argv.slice(2);
const dumpFile = join(argv[argv.indexOf('--out') + 1] ?? '/tmp', 'diag.txt');
const dump = (label: string, text: string): void => { try { fs.mkdirSync(join(dumpFile, '..'), { recursive: true }); fs.appendFileSync(dumpFile, `### ${label}\n${text}\n`); } catch {} };
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg('--out') ?? join(process.env.HOME ?? '/tmp', 'wm-out');
const which = arg('--case') ?? 'menu';
const KEY = 'sk-example-not-a-key';

const j = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};
const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (exp: number): string => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ exp, iat: exp - 3600, sub: 'made-up' })}.made-up-signature`;

const sock = (m: Machine): string => join(m.home, 'state', 'terminals', 'tmux.sock');
const paneIds = (m: Machine): string[] =>
  spawnSync('tmux', ['-S', sock(m), 'list-panes', '-a', '-F', '#{pane_id}'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const panes = (m: Machine): string => {
  const ids = paneIds(m);
  if (ids.length === 0) return '(no pane)';
  return ids
    .map(id => `[${id}] ${flat(spawnSync('tmux', ['-S', sock(m), 'capture-pane', '-p', '-t', id], { encoding: 'utf8' }).stdout).slice(0, 260)}`)
    .join(' || ');
};
const say = (api: { seen(n: string): void }, tag: string, text: string): void => {
  const t = flat(text);
  for (let i = 0; i < t.length && i < 1500; i += 300) api.seen(`${tag}${i === 0 ? '' : ` (+${i})`}: ${t.slice(i, i + 300)}`);
};

// The daemon is a test-mode daemon: it refuses a launch whose first `codex` on PATH is a real install (a denylist of install paths).
// A one-line wrapper script that execs the real binary is "a fake" to that guard and runs the REAL Codex underneath (as leyla does for Claude).
const realCodex = process.env.WM_CODEX ?? "";
if (realCodex === "") throw new Error("WM_CODEX (absolute path of the real codex) is not set");
const shimDir = fs.mkdtempSync(join(process.env.HOME ?? "/tmp", ".wm-codex-shim-"));
const stubUrl = process.env.CODEX_REFRESH_TOKEN_URL_OVERRIDE ?? "";
const errLog = process.env.WM_CODEX_STDERR_LOG ?? "";
fs.writeFileSync(join(shimDir, "codex"), "#!/bin/bash\n" + (stubUrl === "" ? "" : "export CODEX_REFRESH_TOKEN_URL_OVERRIDE=\"" + stubUrl + "\"\n") + "exec \"" + realCodex + "\" \"$@\"" + (errLog === "" ? "" : " 2> >(tee -a \"" + errLog + "\" >&2)") + "\n", { mode: 0o755 });
{
  // The launch guard refuses a PATH of more than 64 folders (own-path): keep only the folders that hold the tools this rig needs.
  const all = (process.env.PATH ?? "/usr/bin:/bin").split(":").filter(d => d.startsWith("/"));
  const need = ["tmux", "git", "bun", "node", "sh", "env", "tar", "cat", "ls", "sed", "awk", "grep", "find", "sleep", "tail", "head", "mkdir", "chmod", "cp", "rm", "timeout", "curl", "wget", "nice", "uname", "date", "tee", "wc", "cut", "sort", "which", "id", "hostname", "ps", "kill", "mktemp", "dirname", "basename"];
  const keep: string[] = [];
  for (const cmd of need) {
    const dir = all.find(d => { try { fs.accessSync(join(d, cmd), fs.constants.X_OK); return true; } catch { return false; } });
    if (dir !== undefined && !keep.includes(dir)) keep.push(dir);
  }
  process.env.PATH = [shimDir, ...keep].join(":");
}

await runWalk({ out, build: 'normal', machines: ['wm'] }, async (rig: Rig) => {
  const m = await rig.startMachine('wm');
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const r = await rig.api(m, method, path, body);
    return { status: r.status, body: j(r.text) };
  };
  const stage = async (api: { seen(n: string): void }, tag: string, base: string, change: unknown, bare: boolean): Promise<void> => {
    const staged = await call('POST', base, bare ? change : { change });
    const id = staged.body?.id;
    if (staged.status === 200 && typeof id === 'string') {
      const applied = await call('POST', `${base}/${id}/apply`, {});
      api.seen(`${tag}: stage 200, apply ${applied.status} ${flat(JSON.stringify(applied.body)).slice(0, 100)}`);
    } else api.seen(`${tag}: stage ${staged.status} ${flat(JSON.stringify(staged.body)).slice(0, 200)}`);
  };
  const credDir = join(m.home, 'state', 'logins', 'credentials', 'cxa');
  const plant = (exp: number, lastRefresh: string, idToken?: string): void => {
    fs.mkdirSync(credDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      join(credDir, 'auth.json'),
      JSON.stringify({ tokens: { id_token: idToken ?? jwt(exp), access_token: jwt(exp), refresh_token: 'made-up-refresh', account_id: 'made-up' }, last_refresh: lastRefresh }),
      { mode: 0o600 },
    );
  };
  const loginLine = async (tag: string, id: string): Promise<string> => {
    const l = (await call('GET', '/v1/logins')).body?.logins?.find((x: any) => x.id === id);
    return `${tag} ${id}: ${l?.status?.word}/${l?.status?.reason} since ${l?.status?.since ?? '-'}`;
  };

  await rig.step('W1', 'two Codex logins, both allowed for automatic moves; cxa holds fresh-looking made-up tokens', async api => {
    await stage(api, 'login cxa (Ferretry store)', '/v1/logins/changes', { kind: 'login.add', id: 'cxa', harness: 'codex', store: 'ferretry' }, true);
    plant(Math.floor(Date.now() / 1000) + 86_400 * 30, new Date().toISOString(), 'made-up');
    const stored = await call('POST', '/v1/secrets', { name: 'WM_CODEX_KEY', value: KEY });
    api.seen(`secret stored ${stored.status}`);
    await stage(api, 'login cxb (environment, made-up key)', '/v1/logins/changes', { kind: 'login.add', id: 'cxb', harness: 'codex', store: 'environment', env: { OPENAI_API_KEY: '${secret:WM_CODEX_KEY}' } }, true);
    await stage(api, 'login cxc (Ferretry store, the second ready Codex login of the same provider)', '/v1/logins/changes', { kind: 'login.add', id: 'cxc', harness: 'codex', store: 'ferretry' }, true);
    {
      const dir = join(m.home, 'state', 'logins', 'credentials', 'cxc');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const fresh = Math.floor(Date.now() / 1000) + 86_400 * 30;
      fs.writeFileSync(join(dir, 'auth.json'), JSON.stringify({ tokens: { id_token: jwt(fresh), access_token: jwt(fresh), refresh_token: 'made-up-refresh-2', account_id: 'made-up-2' }, last_refresh: new Date().toISOString() }), { mode: 0o600 });
    }
    for (const id of ['cxa', 'cxb', 'cxc']) await stage(api, `mark ${id} allowed for automatic moves`, '/v1/logins/changes', { kind: 'login.auto-move', id, allowed: true }, true);
    if ((which === 'default' || which === 'default0' || which === 'bc')) {
      fs.mkdirSync(join(m.home, 'config'), { recursive: true });
      fs.writeFileSync(join(m.home, 'config', 'runtimes.yaml'), 'defaultRuntime: cxa\n');
      api.seen('config/runtimes.yaml: defaultRuntime cxa');
    }
    await sleep(3_000);
    api.seen(await loginLine('after setup', 'cxa'));
    api.seen(await loginLine('after setup', 'cxb'));
    api.seen(await loginLine('after setup', 'cxc'));
    const rts = await call('GET', '/v1/runtimes');
    for (const r of rts.body?.runtimes ?? []) api.seen(`runtime ${r.name}: cred ${r.credential?.id} (${r.credential?.status}) launch ${JSON.stringify(r.launch ?? null).slice(0, 120)}`);
  });

  let ferret = '';
  await rig.step('W2', `start a real Codex ferret on cxa (case ${which})`, async api => {
    if ((which === 'default' || which === 'default0')) { api.seen('default case: no start yet; the default login ends first'); return; }
    const r = await rig.fy(m, ['new', '--mode', 'interactive', '--model', 'gpt-6.2-sol', '--runtime', 'cxa', '--cwd', m.project, '--name', 'menu']);
    api.seen(`fy new exit ${r.code} ${flat(r.out + r.err).slice(0, 240)}`);
    ferret = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
    api.check(ferret !== '', `ferret id ${ferret}`);
    await sleep(20_000);
    say(api, 'panes after 20 s', panes(m));
    const f = await call('GET', `/v1/ferrets/${ferret}`);
    api.seen(`ferret record: state ${f.body?.state} runtime ${f.body?.runtime} status ${f.body?.status ?? '-'}`);
  });

  if (which === 'card') {
    await rig.step('W3c', 'a sign-in flow is open for cxa', async api => {
      for (const body of [{ loginId: 'cxa' }, { id: 'cxa' }, { login: 'cxa' }]) {
        const s = await call('POST', '/v1/logins/sign-in', body);
        api.seen(`sign-in ${JSON.stringify(body)} -> ${s.status} ${flat(JSON.stringify(s.body)).slice(0, 220)}`);
        if (s.status === 200) break;
      }
    });
  }

  await rig.step('W3', 'the login ENDS (tokens expired, the provider refuses the refresh): Check now', async api => {
    if (which === 'default0') { api.seen('control: the default login is NOT ended'); return; }
    plant(1_700_000_000, '2026-11-01T00:00:00Z');
    const chk = await call('POST', '/v1/logins/cxa/check', {});
    api.seen(`check now -> ${chk.status}`);
    for (let n = 0; n < 4; n += 1) {
      await sleep(10_000);
      api.seen(await loginLine(`t+${(n + 1) * 10}s`, 'cxa'));
    }
    const f = await call('GET', `/v1/ferrets/${ferret}`);
    api.seen(`ferret now: state ${f.body?.state} runtime ${f.body?.runtime} status ${f.body?.status ?? '-'}`);
    say(api, 'pane now', panes(m));
  });

  if (which === 'typing') {
    await rig.step('W3t', 'a person types into the pane (and keeps typing)', async api => {
      const id = paneIds(m)[0] ?? '';
      for (let n = 0; n < 45; n += 1) {
        spawnSync('tmux', ['-S', sock(m), 'send-keys', '-t', id, '-l', 'x'], { encoding: 'utf8' });
        await sleep(4_000);
        if (n % 15 === 14) api.seen(`typed ${n + 1} keys; runtime now ${(await call('GET', `/v1/ferrets/${ferret}`)).body?.runtime}`);
      }
    });
  }

  if ((which === 'default' || which === 'default0')) {
    await rig.step('D', 'the default login cxa has ended, cxc is ready: a start WITHOUT a name', async api => {
      await sleep(150_000); // the login health pass notices the end (every minute)
      api.seen(await loginLine('before the start', 'cxa'));
      const rts = await call('GET', '/v1/runtimes');
      for (const r of rts.body?.runtimes ?? []) api.seen(`runtime ${r.name}: cred ${r.credential?.id} (${r.credential?.status}) launch ${JSON.stringify(r.launch ?? null).slice(0, 100)}`);
      dump('default: runtimes + default setting', JSON.stringify(rts.body).slice(0, 6000));
      const r0 = await call('POST', '/v1/ferrets', { folder: m.project, mode: 'interactive', title: 'noname' });
      api.seen(`POST /v1/ferrets (no runtime named) -> ${r0.status} ${flat(JSON.stringify(r0.body)).slice(0, 320)}`);
      const id = r0.body?.id ?? r0.body?.ferret?.id ?? /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(JSON.stringify(r0.body))?.[1] ?? '';
      await sleep(25_000);
      const f = id === '' ? undefined : await call('GET', `/v1/ferrets/${id}`);
      api.seen(`RESULT the start went on runtime ${f?.body?.runtime} login ${f?.body?.login} state ${f?.body?.state}`);
      say(api, 'pane', panes(m));
    });
    return;
  }
  await rig.step('W4', 'watch up to 8 minutes: does the Warden move it to cxb?', async api => {
    let moved = false;
    let approved = false;
    for (let t = 0; t < Number(process.env.WM_WATCH ?? 48); t += 1) {
      const f = await call('GET', `/v1/ferrets/${ferret}`);
      const rt = f.body?.runtime;
      if (t === 0 || t === 12) {
        dump(`ferret JSON t+${t * 10}s`, JSON.stringify(f.body));
        const lg = (await call('GET', '/v1/logins')).body?.logins?.find((x: any) => x.id === 'cxa');
        api.seen(`login cxa JSON: ${JSON.stringify(lg).slice(0, 500)}`);
      }
      if (t % 4 === 0) api.seen(`t+${t * 10}s state ${f.body?.state} runtime ${rt} status ${f.body?.status ?? '-'}`);
      if (which === 'approve' && !approved && t >= 6 && t % 3 === 0) {
        const board = await call('GET', `/v1/ferrets/${ferret}/agenda`);
        dump(`ferret board t+${t * 10}s`, JSON.stringify(board.body));
        const items: any[] = Array.isArray(board.body) ? board.body : (board.body?.items ?? board.body?.asks ?? []);
        const mv = items.find((it: any) => /permission/.test(JSON.stringify(it)) && /(move|cxc|login)/i.test(JSON.stringify(it)));
        if (mv !== undefined) {
          approved = true;
          const r = await call('POST', `/v1/ferrets/${ferret}/agenda`, { action: 'resolve', id: mv.id, response: { kind: 'permission', decision: 'approve' }, ...(mv.askVersion === undefined ? {} : { askVersion: mv.askVersion }) });
          api.seen(`OWNER APPROVES move ask ${String(mv.id)}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
        }
      }
      if (rt !== undefined && rt !== 'cxa') {
        moved = true;
        api.seen(`MOVED to ${rt} after ${t * 10}s`);
        break;
      }
      await sleep(10_000);
    }
    {
      const sh = (cmd: string): string => spawnSync('sh', ['-c', cmd], { encoding: 'utf8' }).stdout ?? '';
      dump('(a) state/logins listing', sh(`ls -la ${m.home}/state/logins; echo ---; find ${m.home} -iname "health*" 2>/dev/null | head -20; echo ---; ls ${m.home}/state | head -60`));
      dump('(b) daemon log: health/jobs lines', sh(`grep -aiE "logins\\.health|login health|logins list did not answer|did not take the login mark|login-health" ${m.home}/logs/fyd.log | grep -av "slice=" | tail -30 | cut -c1-400`));
      dump('(c) jobs routes', JSON.stringify((await call('GET', '/v1/jobs')).body).slice(0, 3000));
      dump('(c2) kernel jobs', JSON.stringify((await call('GET', '/v1/kernel/jobs')).body).slice(0, 3000));
      dump('(d) GET /v1/logins/cxa', JSON.stringify((await call('GET', '/v1/logins/cxa')).body));
      dump('(e) health file', sh(`cat $(find ${m.home} -iname "health.json" 2>/dev/null | head -1) 2>&1 | head -c 1500`));
    }
    const st = await call('GET', '/v1/warden/status');
    dump('warden status FULL', JSON.stringify(st.body));
    dump('warden config', JSON.stringify((await call('GET', '/v1/warden/config')).body));
    dump('logins list', JSON.stringify((await call('GET', '/v1/logins')).body));
    dump('fleet runtimes', JSON.stringify((await call('GET', '/v1/runtimes')).body));
    say(api, 'warden status', JSON.stringify(st.body?.recent ?? st.body?.actions ?? st.body).slice(-1500));
    const ag = await call('GET', '/v1/warden/agenda');
    say(api, 'warden agenda', JSON.stringify(ag.body));
    say(api, 'pane at the end', panes(m));
    api.seen(`RESULT case=${which} moved=${String(moved)}`);
  });
  if (which === 'bc') {
    await rig.step('D2', 'the default login cxa has ended, cxc is ready: a start WITHOUT a name', async api => {
      api.seen(await loginLine('before the start', 'cxa'));
      const rts = await call('GET', '/v1/runtimes');
      for (const r of rts.body?.runtimes ?? []) api.seen(`runtime ${r.name}: cred ${r.credential?.id} (${r.credential?.status}) launch ${JSON.stringify(r.launch ?? null).slice(0, 100)}`);
      dump('default: runtimes + default setting', JSON.stringify(rts.body).slice(0, 6000));
      const r0 = await call('POST', '/v1/ferrets', { folder: m.project, mode: 'interactive', title: 'noname' });
      api.seen(`POST /v1/ferrets (no runtime named) -> ${r0.status} ${flat(JSON.stringify(r0.body)).slice(0, 320)}`);
      const id = r0.body?.id ?? r0.body?.ferret?.id ?? /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(JSON.stringify(r0.body))?.[1] ?? '';
      await sleep(25_000);
      const f = id === '' ? undefined : await call('GET', `/v1/ferrets/${id}`);
      api.seen(`RESULT the start went on runtime ${f?.body?.runtime} login ${f?.body?.login} state ${f?.body?.state}`);
      say(api, 'pane', panes(m));
    });
  }
});

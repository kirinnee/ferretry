/**
 * WARDEN WALK (raizy, brent's NIGHT-WARDEN): a REAL Codex 0.170.0 ferret stands on its sign-in menu while its login has ENDED.
 * Real compiled fy/fyd, real tmux, real Codex; logins and keys are made up; no model call (the menu shows before any request).
 *   bun scripts/morning-walk/wardmenu.ts --build normal --out <dir> [--case menu|card|typing]
 * Cases: menu = the ferret on the menu, nobody near it -> the Warden should MOVE it to the allowed second login (cxb).
 *        card = a sign-in card is open on it (POST /v1/logins/sign-in) -> it must STAY.
 *        typing = a person types into its pane -> it must STAY.
 */
import * as fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { type Machine, type Rig, flat, runWalk, sleep } from './rig.ts';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg('--out') ?? join(process.env.HOME ?? '/tmp', 'wm-out');
const which = arg('--case') ?? 'menu';
const MAKE_UP_KEY = 'sk-example-not-a-key';

const j = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const panes = (m: Machine): string => {
  const sock = join(m.home, 'state', 'terminals', 'tmux.sock');
  const list = spawnSync('tmux', ['-S', sock, 'list-panes', '-a', '-F', '#{session_name}:#{pane_id}'], { encoding: 'utf8' });
  if (list.status !== 0) return `(no tmux: ${flat(list.stderr).slice(0, 120)})`;
  return list.stdout
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const pane = line.split(':').slice(1).join(':');
      const cap = spawnSync('tmux', ['-S', sock, 'capture-pane', '-p', '-t', pane], { encoding: 'utf8' });
      return `[${line}] ${flat(cap.stdout).slice(0, 400)}`;
    })
    .join(' || ');
};

await runWalk({ out, build: 'normal', machines: ['wm'] }, async (rig: Rig) => {
  const m = await rig.startMachine('wm');
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const r = await rig.api(m, method, path, body);
    return { status: r.status, body: j(r.text) };
  };
  const change = async (api: { seen(n: string): void }, tag: string, base: string, change: unknown, bare: boolean): Promise<void> => {
    const staged = await call('POST', base, bare ? change : { change });
    api.seen(`${tag} stage ${staged.status} ${flat(JSON.stringify(staged.body)).slice(0, 220)}`);
    const id = staged.body?.id;
    if (staged.status === 200 && typeof id === 'string') {
      const applied = await call('POST', `${base}/${id}/apply`, {});
      api.seen(`${tag} apply ${applied.status} ${flat(JSON.stringify(applied.body)).slice(0, 200)}`);
    }
  };

  const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = (exp: number): string => b64({ alg: 'none', typ: 'JWT' }) + '.' + b64({ exp, iat: exp - 3600, sub: 'made-up' }) + '.made-up-signature';
  const hostAuth = join(m.parent, 'user-home', '.codex', 'auth.json');
  const plantTokens = (exp: number, lastRefresh: string): void => {
    spawnSync('mkdir', ['-p', join(m.parent, 'user-home', '.codex')]);
    fs.writeFileSync(hostAuth, JSON.stringify({ tokens: { id_token: jwt(exp), access_token: jwt(exp), refresh_token: 'made-up-refresh', account_id: 'made-up' }, last_refresh: lastRefresh }), { mode: 0o600 });
  };
  plantTokens(Math.floor(Date.now() / 1000) + 86_400 * 30, new Date().toISOString());
  await rig.step('W1', 'two Codex logins, both allowed for automatic moves', async api => {
    await change(api, 'login cxa (store ferretry, never signed in)', '/v1/logins/changes', { kind: 'login.add', id: 'cxa', harness: 'codex', store: 'ferretry' }, true);
    const stored = await call('POST', '/v1/secrets', { name: 'WM_CODEX_KEY', value: MAKE_UP_KEY });
    api.seen(`secret stored ${stored.status}`);
    await change(api, 'login cxb (environment, made-up key)', '/v1/logins/changes', { kind: 'login.add', id: 'cxb', harness: 'codex', store: 'environment', env: { OPENAI_API_KEY: '${secret:WM_CODEX_KEY}' } }, true);
    for (const id of ['cxa', 'cxb'])
      await change(api, `auto-move mark ${id}`, '/v1/logins/changes', { kind: 'login.auto-move', id, allowed: true }, true);
    const logins = await call('GET', '/v1/logins');
    for (const l of logins.body?.logins ?? [])
      api.seen(`login ${l.id}: harness ${l.harness} store ${l.store} status ${l.status?.word}/${l.status?.reason} allowAutoMove ${String(l.allowAutoMove)} disabled ${JSON.stringify(l.disabled ?? null)}`);
    const rts = await call('GET', '/v1/runtimes');
    for (const r of rts.body?.runtimes ?? [])
      api.seen(`runtime ${r.name}: cred ${r.credential?.id} (${r.credential?.status}) profile ${r.profile} launch ${JSON.stringify(r.launch ?? null).slice(0, 160)}`);
    const w = await call('GET', '/v1/warden/config');
    api.seen(`warden autoMove: ${flat(JSON.stringify(w.body?.autoMove ?? w.body)).slice(0, 400)} enabled=${String(w.body?.enabled)}`);
  });

  if (which === "probe") {
    await rig.step("P1", "plant tokens in the owned store of cxa, Check now, watch the status", async api => {
      const dir = join(m.home, "state", "logins", "credentials", "cxa");
      spawnSync("mkdir", ["-p", dir], { encoding: "utf8" });
      spawnSync("chmod", ["700", dir]);
      plantTokens(1_700_000_000, "2026-11-01T00:00:00Z");
      fs.copyFileSync(hostAuth, join(dir, "auth.json"));
      fs.chmodSync(join(dir, "auth.json"), 0o600);
      api.seen("planted EXPIRED tokens at " + dir + "/auth.json");
      const show = async (tag: string): Promise<void> => {
        const l = (await call("GET", "/v1/logins")).body?.logins?.find((x: any) => x.id === "cxa");
        api.seen(tag + " cxa status " + JSON.stringify(l?.status ?? null).slice(0, 460) + " ended " + JSON.stringify(l?.ended ?? null).slice(0, 160));
      };
      await show("before check");
      const chk = await call("POST", "/v1/logins/cxa/check", {});
      api.seen("check now " + chk.status + " " + flat(JSON.stringify(chk.body)).slice(0, 460));
      for (let n = 0; n < 8; n += 1) { await sleep(15_000); await show("t+" + String((n + 1) * 15) + "s"); }
      api.seen("dir now: " + flat(spawnSync("sh", ["-c", "ls -la " + dir], { encoding: "utf8" }).stdout));
      const w = await call("GET", "/v1/warden/status");
      api.seen("warden status " + flat(JSON.stringify(w.body)).slice(900, 1700));
    });
    return;
  }
  let ferret = '';
  await rig.step('W2', `start a real Codex ferret on cxa (case ${which})`, async api => {
    const r = await rig.fy(m, ['new', '--runtime', 'cxa', '--cwd', m.project, '--name', 'menu', 'hello']);
    api.seen(`fy new exit ${r.code} ${flat(r.out + r.err).slice(0, 300)}`);
    const found = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err);
    ferret = found?.[1] ?? '';
    api.check(ferret !== '', `ferret id ${ferret}`);
    await sleep(15_000);
    api.seen(`panes after 15 s: ${panes(m)}`);
    const f = await call('GET', `/v1/ferrets/${ferret}`);
    api.seen(`ferret record: state ${f.body?.state} runtime ${f.body?.runtime} agent ${f.body?.agent} harness ${f.body?.harness}`);
  });

  if (which === 'card') {
    await rig.step('W3c', 'open a sign-in card on cxa', async api => {
      const s = await call('POST', '/v1/logins/sign-in', { loginId: 'cxa' });
      api.seen(`sign-in card start ${s.status} ${flat(JSON.stringify(s.body)).slice(0, 300)}`);
    });
  }
  if (which === 'typing') {
    await rig.step('W3t', 'a person types into the pane', async api => {
      const sock = join(m.home, 'state', 'terminals', 'tmux.sock');
      const list = spawnSync('tmux', ['-S', sock, 'list-panes', '-a', '-F', '#{pane_id}'], { encoding: 'utf8' });
      const pane = list.stdout.split('\n').filter(Boolean)[0];
      for (let n = 0; n < 40; n += 1) {
        spawnSync('tmux', ['-S', sock, 'send-keys', '-t', pane ?? '', '-l', 'x'], { encoding: 'utf8' });
        await sleep(4_000);
        if (n % 10 === 9) api.seen(`typing ${n + 1} keys, runtime now ${(await call('GET', `/v1/ferrets/${ferret}`)).body?.runtime}`);
      }
    });
  }

  await rig.step('W4', 'watch 6 minutes: does the Warden move it to cxb?', async api => {
    let moved = false;
    for (let t = 0; t < 36; t += 1) {
      const f = await call('GET', `/v1/ferrets/${ferret}`);
      const rt = f.body?.runtime;
      if (t % 3 === 0) api.seen(`t+${t * 10}s state ${f.body?.state} runtime ${rt}`);
      if (rt !== undefined && rt !== 'cxa') {
        moved = true;
        api.seen(`MOVED to ${rt} after ${t * 10}s`);
        break;
      }
      await sleep(10_000);
    }
    const st = await call('GET', '/v1/warden/status');
    api.seen(`warden status: ${flat(JSON.stringify(st.body)).slice(0, 900)}`);
    const rep = await call('GET', '/v1/warden/report');
    api.seen(`warden report: ${flat(JSON.stringify(rep.body)).slice(0, 900)}`);
    api.seen(`panes at the end: ${panes(m)}`);
    api.seen(`RESULT case=${which} moved=${String(moved)}`);
  });
});

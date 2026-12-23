/**
 * crashwalk.ts <tree> — CRASH WALK (shona's finding: a hard stop during a save leaves state/kernel/fence-departed.dirty and the daemon then refuses every
 * fenced file read for good). COMPILED fyd/fy (UT_CBIN), every round its OWN throwaway home under UT_ROOT, never fy5.
 *   A  an existing home: boot, (clean stop), boot again, kill -9 of exactly my own fyd 0..8 s after that boot started, boot again
 *   B  a FRESH home (the first saves happen): boot, kill -9 0..8 s after the boot started, boot again
 *   C  kill -9 while three ferrets work and files are being read through the app's route
 *   D  SIGTERM as an update does, SIGKILL 1 s after it
 * After each round: does it boot, any *.dirty file, does a file read through GET /v1/ferrets/:id/fs/file answer, are ferrets/secret there, `fy doctor` 0.
 * UT_RA UT_RB UT_RC UT_RD = rounds of each (default 10). A line per round, a count per mode; no single yes.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, PROJ, prepWorld, say, sleep } from './lib.ts';

const tree = process.argv[2] ?? '';
const CB = process.env.UT_CBIN as string;
const ROOT = process.env.UT_ROOT as string;
const N: Record<string, number> = { A: Number(process.env.UT_RA ?? 10), B: Number(process.env.UT_RB ?? 10), C: Number(process.env.UT_RC ?? 10), D: Number(process.env.UT_RD ?? 10), G: (process.env.UT_GKINDS ?? 'kill,term,work').split(',').length * Number(process.env.UT_RG ?? 0) };
prepWorld();
const userHome = join(ROOT, 'userhome');
let portCounter = Number(process.env.UT_BASEPORT ?? 7700);

interface Round { mode: string; n: number; home: string; port: number }
const envOf = (r: Round): Record<string, string> => ({
  PATH: `${BIN}:/usr/bin:/bin`, HOME: userHome, FY_HOME: r.home, FY_PORT: String(r.port), FY_URL: `http://127.0.0.1:${r.port}`, LANG: 'C.UTF-8',
  FY_MODEL_CATALOG: 'off', FY_LOCAL_MODELS: 'off', FY_RELAY_DIRECTORY_ORIGIN: 'off', FY_UPDATE_CHECK: 'off',
});
const fy = (r: Round, args: string[], input?: string) => {
  const c = Bun.spawnSync([join(CB, 'fy'), ...args], { cwd: PROJ, env: envOf(r), stdin: input === undefined ? 'ignore' : new TextEncoder().encode(input), timeout: 60_000 });
  return { code: c.exitCode ?? 99, out: c.stdout.toString(), err: c.stderr.toString() };
};
const call = async (r: Round, method: string, route: string, body?: unknown): Promise<{ status: number; text: string; json: any }> => {
  try {
    const token = readFileSync(join(r.home, 'state/gate/admin-token'), 'utf8').trim();
    const response = await fetch(`http://127.0.0.1:${r.port}${route}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-fy-request-id': crypto.randomUUID() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20_000) });
    const text = await response.text();
    let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: response.status, text, json };
  } catch (error) { return { status: 0, text: String(error), json: undefined }; }
};
interface Ev { sig: string; sigAt: number; markerAtSignal: boolean; markerSamples: string; sinceReadyMs: number | null; code?: number; exitAt?: number }
interface Proc { pid: number; log: string; started: number; exited: Promise<number>; samples: { t: number; m: boolean }[]; readyAt?: number; ev?: Ev; home: string }
const bootWith = (bin: string, r: Round, tag: string): Proc => {
  mkdirSync(join(r.home, '..'), { recursive: true });
  const log = join(ROOT, 'logs', `${r.mode}${r.n}-${tag}.log`);
  mkdirSync(join(ROOT, 'logs'), { recursive: true });
  writeFileSync(log, '');
  const child = Bun.spawn(['setsid', join(bin, 'fyd')], { cwd: PROJ, env: envOf(r), stdin: 'ignore', stdout: Bun.file(log), stderr: Bun.file(log) });
  child.unref();
  const marker = join(r.home, 'state/kernel/fence-departed.dirty');
  const p: Proc = { pid: child.pid, log, started: Date.now(), exited: child.exited, samples: [], home: r.home };
  const timer = setInterval(() => p.samples.push({ t: Date.now(), m: existsSync(marker) }), 100);
  void child.exited.then(code => { clearInterval(timer); if (p.ev) { p.ev.code = code; p.ev.exitAt = Date.now(); } });
  return p;
};
const boot = (r: Round, tag: string): Proc => bootWith(CB, r, tag);
const cmd = (pid: number): string => { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' '); } catch { return ''; } };
const isMine = (p: Proc): boolean => /\/fyd( |$)/u.test(cmd(p.pid));
const alive = (pid: number): boolean => existsSync(`/proc/${pid}`) && !/^Z/u.test((readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1] ?? ''));
const kill = (p: Proc, sig: 'SIGKILL' | 'SIGTERM'): boolean => {
  if (!isMine(p)) return false;
  if (p.ev === undefined) {
    const now = Date.now();
    const last2 = p.samples.filter(x => x.t >= now - 2000);
    p.ev = { sig, sigAt: now, markerAtSignal: last2.length > 0 && (last2[last2.length - 1] as { m: boolean }).m, markerSamples: `${last2.filter(x => x.m).length} of ${last2.length} samples in the last 2 s`, sinceReadyMs: p.readyAt === undefined ? null : now - p.readyAt };
  }
  process.kill(p.pid, sig);
  return true;
};
/** After the end: exit code, whether the marker was there before the signal, seconds since 'ready', and whether it is there 2 s after the end. */
const evText = async (p: Proc): Promise<string> => {
  await Promise.race([p.exited, sleep(20_000)]);
  await sleep(2100);
  const e = p.ev;
  if (e === undefined) return 'no signal recorded';
  const after = existsSync(join(p.home, 'state/kernel/fence-departed.dirty'));
  return `[(a) marker before the signal: ${e.markerAtSignal ? 'YES' : 'no'} (${e.markerSamples}); (b) exit code ${e.code ?? 'still running'}${e.code === 143 ? ' (143 = nobody listened)' : e.code === 0 ? ' (0 = stopped itself)' : ''}${e.exitAt === undefined ? '' : ' after ' + (e.exitAt - e.sigAt) + ' ms'}; (c) ${e.sinceReadyMs === null ? 'signal came BEFORE ready' : (e.sinceReadyMs / 1000).toFixed(1) + ' s after ready'}; (d) marker 2 s after the end: ${after ? 'YES' : 'no'}]`;
};
const ready = async (p: Proc, ms = 60_000): Promise<boolean> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (/\bfyd \S+ ready \(/u.test(existsSync(p.log) ? readFileSync(p.log, 'utf8') : '')) { p.readyAt ??= Date.now(); return true; }
    if (!alive(p.pid)) return false;
    await sleep(150);
  }
  return false;
};
const gone = async (p: Proc, ms = 30_000): Promise<boolean> => { const until = Date.now() + ms; while (Date.now() < until) { if (!alive(p.pid)) return true; await sleep(100); } return !alive(p.pid); };
const dirtyFiles = (home: string): string[] => {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 5) return;
    let entries: string[] = []; try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) { const f = join(dir, e); if (e.endsWith('.dirty')) found.push(f.replace(home, '~')); else { try { if (statSync(f).isDirectory()) walk(f, depth + 1); } catch { /* gone */ } } }
  };
  walk(join(home, 'state'), 0);
  return found;
};
const endTmux = (r: Round): void => { const sock = join(r.home, 'state/terminals/tmux.sock'); if (existsSync(sock)) Bun.spawnSync(['tmux', '-S', sock, 'kill-server'], { stdout: 'ignore', stderr: 'ignore' }); };
const seed = async (r: Round, ferrets: number): Promise<string[]> => {
  fy(r, ['secret', 'set', 'CRASH_SECRET'], 'made-up-crash-secret');
  fy(r, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cw-host']);
  const ids: string[] = [];
  for (let i = 0; i < ferrets; i++) {
    const s = await call(r, 'POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'interactive', runtime: 'cw-host', name: `Crash${i}` });
    if (s.json?.id) ids.push(String(s.json.id));
  }
  return ids;
};
const readOnce = async (r: Round, id: string): Promise<number> => (await call(r, 'GET', `/v1/ferrets/${id}/fs/file?path=README.md`)).status;

interface Verdict { probe: string; open: string; projfiles: string; boots: boolean; dirty: string[]; read: string; ferrets: string; secret: string; doctor: string; log: string }
const check = async (r: Round, p: Proc, expectFerrets: number, expectSecret: boolean): Promise<Verdict> => {
  const v: Verdict = { probe: 'n/a', open: 'n/a', projfiles: 'n/a', boots: false, dirty: [], read: 'n/a', ferrets: 'n/a', secret: 'n/a', doctor: 'n/a', log: '' };
  v.boots = await ready(p);
  v.dirty = dirtyFiles(r.home);
  const logText = existsSync(p.log) ? readFileSync(p.log, 'utf8') : '';
  v.log = (logText.split('\n').find(l => /fence|FENCE|Unfinished save/u.test(l)) ?? '').slice(0, 200);
  if (!v.boots) return v;
  // shona's probe: after 10 s of running, broken = the marker still there, 'Unfinished save' in the log, 'a job failed' (plugin-host.scan) growing, 'root refused: fenced'
  await sleep(10_000);
  const fydLog = (): string => { try { return readFileSync(join(r.home, 'logs/fyd.log'), 'utf8'); } catch { return ''; } };
  const cnt = (re: RegExp, t: string): number => (t.match(re) ?? []).length;
  const t1 = fydLog() + '\n' + (existsSync(p.log) ? readFileSync(p.log, 'utf8') : '');
  const failing1 = cnt(/a job failed[^\n]*plugin-host\.scan|plugin-host\.scan[^\n]*a job failed/gu, t1);
  await sleep(4000);
  const t2 = fydLog() + '\n' + (existsSync(p.log) ? readFileSync(p.log, 'utf8') : '');
  const failing2 = cnt(/a job failed[^\n]*plugin-host\.scan|plugin-host\.scan[^\n]*a job failed/gu, t2);
  const stillDirty = dirtyFiles(r.home);
  const unfinished = cnt(/Unfinished save at state\/kernel\/fence-departed\.dirty/gu, t2);
  const fenced = cnt(/root refused: fenced/gu, t2);
  const cutOff = cnt(/A save of the private-file list was cut off/gu, t2);
  v.probe = `marker after 10 s ${stillDirty.length === 0 ? 'gone' : 'STILL THERE'}; 'Unfinished save' x${unfinished}; failing plugin-host.scan jobs ${failing1} then ${failing2} 4 s later${failing2 > failing1 ? ' (GROWING)' : ''}; 'root refused: fenced' x${fenced}; 'cut off' line x${cutOff}${stillDirty.length === 0 && cutOff > 0 ? ' (healed)' : ''}`;
  v.dirty = stillDirty;
  (v as Verdict & { broken?: boolean }).broken = stillDirty.length > 0 || unfinished > 0 || failing2 > failing1 || fenced > 0;
  const list = await call(r, 'GET', '/v1/ferrets');
  const ids = ((list.json?.ferrets ?? list.json ?? []) as { id: string }[]).map(f => f.id).filter(Boolean);
  v.ferrets = `${ids.length}/${expectFerrets}`;
  let target = ids[0];
  if (target === undefined) {
    fy(r, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cw-host']);
    const s = await call(r, 'POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'interactive', runtime: 'cw-host', name: 'CrashProbe' });
    target = s.json?.id ? String(s.json.id) : undefined;
  }
  if (target !== undefined) {
    await sleep(1500);
    const rd = await call(r, 'GET', `/v1/ferrets/${target}/fs/file?path=README.md`);
    v.read = `${rd.status}${rd.status === 200 ? '' : ' ' + rd.text.slice(0, 120).replace(/\s+/g, ' ')}`;
  } else v.read = 'no ferret to read through';
  // the fenced act: OPENING a folder (starting a ferret in it) and listing a project's files; a refusal here is the fault (503 private_unpinned)
  fy(r, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cw-host']);
  const opened = await call(r, 'POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'interactive', runtime: 'cw-host', name: 'CrashOpen' });
  v.open = `${opened.status}${opened.status >= 300 ? ' ' + opened.text.slice(0, 160).replace(/\s+/g, ' ') : ''}`;
  const projects = await call(r, 'GET', '/v1/projects');
  const pid = ((projects.json?.projects ?? projects.json ?? []) as { id?: string }[])[0]?.id;
  if (pid !== undefined) { const pf = await call(r, 'GET', `/v1/projects/${pid}/files`); v.projfiles = `${pf.status}${pf.status >= 300 ? ' ' + pf.text.slice(0, 160).replace(/\s+/g, ' ') : ''}`; }
  if (expectSecret) { const s = fy(r, ['secret', 'ls']); v.secret = s.out.includes('CRASH_SECRET') ? 'there' : `MISSING (${s.code})`; }
  const d = fy(r, ['doctor']); v.doctor = String(d.code);
  return v;
};
const bad = (v: Verdict, expectFerrets: number, expectSecret: boolean): string[] => {
  const why: string[] = [];
  if (!v.boots) why.push('did not boot');
  if ((v as Verdict & { broken?: boolean }).broken) why.push(`REFUSES: ${v.probe}`);
  if (v.boots && !v.read.startsWith('200')) why.push(`file read ${v.read}`);
  if (v.boots && !v.open.startsWith('20')) why.push(`opening a folder ${v.open}`);
  if (v.boots && v.projfiles !== 'n/a' && !v.projfiles.startsWith('200')) why.push(`project files ${v.projfiles}`);
  if (v.boots && expectFerrets > 0 && v.ferrets !== 'n/a' && Number(v.ferrets.split('/')[0]) < expectFerrets) why.push(`ferrets ${v.ferrets}`);
  if (v.boots && expectSecret && v.secret !== 'there') why.push(`secret ${v.secret}`);
  if (v.boots && v.doctor !== '0') why.push(`doctor ${v.doctor}`);
  return why;
};
const counts: Record<string, { rounds: number; bad: number; reasons: string[]; aimed?: number; termLeft?: number; markerLeft?: number }> = {};
for (const mode of ['G', 'A', 'B', 'C', 'D']) {
  counts[mode] = { rounds: 0, bad: 0, reasons: [] };
  for (let n = 1; n <= (N[mode] as number); n++) {
    portCounter += 1;
    const r: Round = { mode, n, home: join(ROOT, 'homes', `${mode}${n}`), port: portCounter };
    mkdirSync(join(ROOT, 'homes'), { recursive: true });
    let expectFerrets = 0, expectSecret = false, how = '';
    let p = boot(r, 'b1');
    let aimedKind = '';
    if (mode === 'G') {
      // AIMED: a watcher looks every ~1 ms for state/kernel/fence-departed.dirty and signals my own fyd the moment the file is there (SIGKILL after a SIGSTOP on sight; or SIGTERM)
      const kinds = (process.env.UT_GKINDS ?? 'kill,term,work').split(',');
      const per = N.G / kinds.length;
      aimedKind = kinds[Math.min(kinds.length - 1, Math.floor((n - 1) / per))] as string;
      const marker = join(r.home, 'state/kernel/fence-departed.dirty');
      if (aimedKind === 'work') {
        await ready(p);
        const ids = await seed(r, 3);
        expectFerrets = ids.length; expectSecret = true;
        for (const id of ids) void call(r, 'POST', `/v1/ferrets/${id}/stop`, {}).then(() => call(r, 'POST', `/v1/ferrets/${id}/resume`, {}));
      }
      const t0 = Date.now();
      let seenAt = -1;
      const moment = aimedKind.startsWith('m1') ? 1 : aimedKind.startsWith('m2') ? 2 : 0;
      const kdir = join(r.home, 'state/kernel');
      const sig = aimedKind.endsWith('term') ? 'SIGTERM' : 'SIGKILL';
      while (Date.now() - t0 < 25_000) {
        const hit = moment === 1 ? existsSync(kdir) : moment === 2 ? [p.log, join(r.home, 'logs/fyd.log')].some(x => existsSync(x) && readFileSync(x, 'utf8').includes('the daemon is serving')) : existsSync(marker);
        if (moment > 0 && hit) {
          seenAt = Date.now() - p.started;
          kill(p, sig);
          break;
        }
        if (moment === 0 && existsSync(marker)) {
          seenAt = Date.now() - p.started;
          if (aimedKind === 'term') kill(p, 'SIGTERM');
          else { if (isMine(p)) { try { process.kill(p.pid, 'SIGSTOP'); } catch { /* gone */ } } kill(p, 'SIGKILL'); }
          break;
        }
        await Bun.sleep(1);
      }
      if (seenAt < 0) { kill(p, 'SIGKILL'); how = `aimed ${aimedKind}: NO MARKER SEEN in 25 s (round not aimed)`; }
      else how = `aimed ${aimedKind}: ${moment === 0 ? 'marker' : moment === 1 ? 'state/kernel appeared' : "'the daemon is serving' in the log"} seen ${seenAt} ms after the boot began, ${moment > 0 ? sig : aimedKind === 'term' ? 'SIGTERM' : 'SIGSTOP then SIGKILL'} sent at once`;
      if (seenAt >= 0) counts.G.aimed = (counts.G.aimed ?? 0) + 1;
      await gone(p, 20_000);
      how += ' ' + await evText(p);
      if (aimedKind.endsWith('term') && existsSync(marker)) { counts.G.termLeft = (counts.G.termLeft ?? 0) + 1; how += ' SIGTERM LEFT A MARKER'; }
      if (!aimedKind.endsWith('term') && seenAt >= 0 && existsSync(marker)) counts.G.markerLeft = (counts.G.markerLeft ?? 0) + 1;
    } else if (mode === 'B') {
      // shona: the failing stops came 0.3-1.5 s after the very first start (between 'serving' and 'ready'): most of B aims there; half SIGTERM, half SIGKILL
      const early = Math.random() < 0.75;
      const at = early ? 300 + Math.floor(Math.random() * 1200) : Math.floor(Math.random() * 8000);
      await sleep(at);
      const term = n % 2 === 0;
      const ok = kill(p, term ? 'SIGTERM' : 'SIGKILL');
      let escalated = false;
      const tTerm = Date.now();
      let exitInfo = '';
      if (term) { const waited = await Promise.race([p.exited.then(c => `exit ${c} after ${Date.now() - tTerm} ms`), sleep(1000).then(() => '')]); exitInfo = waited; if (waited === '' && alive(p.pid)) { escalated = kill(p, 'SIGKILL'); exitInfo = 'still up after 1 s: SIGKILL'; } }
      how = `${term ? 'SIGTERM' : 'kill -9'} at ${at} ms after the first boot began${term ? ` (${exitInfo})` : ''} (${ok ? 'sent' : 'NOT MY PID'})`;
      await gone(p);
      how += ' ' + await evText(p);
    } else {
      if (!(await ready(p))) { say(`${mode}${n}: first boot did not get ready`); }
      const ids = await seed(r, mode === 'A' ? 1 : 3);
      expectFerrets = ids.length; expectSecret = true;
      if (mode === 'A') {
        kill(p, 'SIGTERM'); await gone(p); endTmux(r);
        p = boot(r, 'b2');
        const at = Math.floor(Math.random() * 8000);
        await sleep(at);
        const ok = kill(p, 'SIGKILL'); how = `clean stop, then kill -9 at ${at} ms after the second boot began (${ok ? 'killed' : 'NOT MY PID'})`;
        await gone(p);
        how += ' ' + await evText(p);
      } else if (mode === 'C') {
        let stop = false;
        const reader = (async () => { while (!stop) { for (const id of ids) void readOnce(r, id); await sleep(40); } })();
        // saves while ferrets work: more writes, a few reads of the same route
        for (const id of ids) void call(r, 'POST', `/v1/ferrets/${id}/stop`, {}).then(() => call(r, 'POST', `/v1/ferrets/${id}/resume`, {}));
        const at = Math.floor(Math.random() * 4000);
        await sleep(at);
        const ok = kill(p, 'SIGKILL'); stop = true; await reader;
        how = `kill -9 ${at} ms into three ferrets working + reads (${ok ? 'killed' : 'NOT MY PID'})`;
        await gone(p);
        how += ' ' + await evText(p);
      } else {
        for (const id of ids) void call(r, 'POST', `/v1/ferrets/${id}/stop`, {}).then(() => call(r, 'POST', `/v1/ferrets/${id}/resume`, {}));
        await sleep(300);
        const tT = Date.now();
        const t = kill(p, 'SIGTERM');
        const ex = await Promise.race([p.exited.then(c => `exited by itself with code ${c} after ${Date.now() - tT} ms`), sleep(1000).then(() => '')]);
        const k = ex === '' && alive(p.pid) ? kill(p, 'SIGKILL') : false;
        how = `SIGTERM (${t ? 'sent' : 'NOT MY PID'}), SIGKILL 1 s later (${k ? 'daemon was still up: killed' : ex})`;
        await gone(p);
        how += ' ' + await evText(p);
      }
    }
    endTmux(r);
    const p2 = boot(r, 'final');
    const v = await check(r, p2, expectFerrets, expectSecret);
    const why = bad(v, expectFerrets, expectSecret);
    if (how.includes('SIGTERM LEFT A MARKER')) why.push('SIGTERM left a marker');
    counts[mode].rounds += 1;
    if (why.length > 0) { counts[mode].bad += 1; counts[mode].reasons.push(`${mode}${n}: ${why.join('; ')}${v.log ? ` | ${v.log}` : ''}`); }
    console.log(`${mode}${n} | ${how} | boots ${v.boots} | dirty ${v.dirty.length === 0 ? 'none' : v.dirty.join(',')} | file read ${v.read} | probe: ${v.probe} | open folder ${v.open} | project files ${v.projfiles} | ferrets ${v.ferrets} | secret ${v.secret} | doctor ${v.doctor} | ${why.length === 0 ? 'OK' : 'RED: ' + why.join('; ')}`);
    kill(p2, 'SIGTERM'); await gone(p2, 20_000); if (alive(p2.pid)) kill(p2, 'SIGKILL'); endTmux(r);
  }
}

// ── E: one home BROKEN by the base build (a marker left by kill -9) is started with THIS build: it must recover by itself, say the limit in the log,
//    answer file reads, and the second start must be quiet. UT_CBIN_BASE = compiled base build; UT_RE = how many broken homes to recover (default 0).
const baseBin = process.env.UT_CBIN_BASE;
const wantE = Number(process.env.UT_RE ?? 0);
const eRows: string[] = [];
if (baseBin !== undefined && wantE > 0) {
  let found = 0;
  for (let tries = 1; tries <= Number(process.env.UT_EMAX ?? 60) && found < wantE; tries++) {
    portCounter += 1;
    const r: Round = { mode: 'E', n: tries, home: join(ROOT, 'homes', `E${tries}`), port: portCounter };
    const pb = bootWith(baseBin, r, 'base');
    // AIMED: watch for the marker every ~1 ms, SIGSTOP on sight, then SIGKILL (the base build leaves it only for a moment)
    const eMarker = join(r.home, 'state/kernel/fence-departed.dirty');
    const eT0 = Date.now();
    while (Date.now() - eT0 < 20_000 && !existsSync(eMarker)) await Bun.sleep(0);
    if (existsSync(eMarker) && isMine(pb)) { try { process.kill(pb.pid, 'SIGSTOP'); } catch { /* gone */ } }
    kill(pb, 'SIGKILL');
    await Promise.race([pb.exited, sleep(1500)]);
    if (alive(pb.pid)) kill(pb, 'SIGKILL');
    await gone(pb);
    endTmux(r);
    const dirty = dirtyFiles(r.home);
    if (dirty.length === 0) continue;
    found += 1;
    const p1 = boot(r, 'fix1');
    const v = await check(r, p1, 0, false);
    const text1 = existsSync(p1.log) ? readFileSync(p1.log, 'utf8') : '';
    const said = text1.split('\n').filter(l => /cut off|The limit|fence-departed|Unfinished save/u.test(l)).map(l => l.slice(0, 260));
    kill(p1, 'SIGTERM'); await gone(p1, 20_000); if (alive(p1.pid)) kill(p1, 'SIGKILL'); endTmux(r);
    const p2 = boot(r, 'fix2');
    const v2 = await check(r, p2, 0, false);
    const text2 = existsSync(p2.log) ? readFileSync(p2.log, 'utf8') : '';
    const quiet = !/cut off|The limit|Unfinished save/u.test(text2);
    kill(p2, 'SIGTERM'); await gone(p2, 20_000); if (alive(p2.pid)) kill(p2, 'SIGKILL'); endTmux(r);
    const limitFile = existsSync(join(r.home, 'state/kernel/fence-departed.limit.txt'));
    const why = [...bad(v, 0, false), ...(v2.boots ? [] : ['second start did not boot']), ...(quiet ? [] : ['second start NOT quiet']), ...(limitFile ? [] : ['state/kernel/fence-departed.limit.txt MISSING after healing'])];
    eRows.push(`E${found} (broken by the base build after ${tries} tries; marker ${dirty.join(',')}) | first start with the fix: boots ${v.boots}, dirty after ${v.dirty.length === 0 ? 'none' : v.dirty.join(',')}, file read ${v.read}, doctor ${v.doctor}; log says: ${said.join(' / ') || '(nothing about it)'} | fence-departed.limit.txt ${limitFile ? 'there' : 'MISSING'} | second start: boots ${v2.boots}, quiet ${quiet}, dirty ${v2.dirty.length === 0 ? 'none' : v2.dirty.join(',')}, file read ${v2.read} | ${why.length === 0 ? 'OK' : 'RED: ' + why.join('; ')}`);
    console.log(eRows[eRows.length - 1]);
  }
  if (found < wantE) console.log(`E: only ${found} of ${wantE} homes were broken by the base build within the tries — NOT ENOUGH to count`);
}

// ── H: kill -9 with 3 ferrets working, start again, then START A FERRET AT ONCE; if refused again after 1, 3, 10 and 30 s: how many meet a refusal, and when it clears;
//    and do the 3 ferrets that were working come back by themselves, and after how long (state polled every second for 60 s)
const hRows: string[] = [];
const wantH = Number(process.env.UT_RH ?? 0);
const hClear: number[] = [];
let hRefused = 0;
for (let n = 1; n <= wantH; n++) {
  portCounter += 1;
  const r: Round = { mode: 'H', n, home: join(ROOT, 'homes', `H${n}`), port: portCounter };
  let p = boot(r, 'h1');
  await ready(p);
  const ids = await seed(r, 3);
  for (const id of ids) void call(r, 'POST', `/v1/ferrets/${id}/stop`, {}).then(() => call(r, 'POST', `/v1/ferrets/${id}/resume`, {}));
  const at = Math.floor(Math.random() * 4000);
  await sleep(at);
  kill(p, 'SIGKILL');
  await gone(p);
  // the ferrets' own terminals (tmux) are NOT ended: a kill -9 of the daemon leaves them running, and the new daemon must find them
  p = boot(r, 'h2');
  const up = await ready(p);
  const tReady = Date.now();
  if (!up) { hRows.push(`H${n}: kill -9 ${at} ms into 3 ferrets working; next start did NOT boot | RED`); continue; }
  const stateOf = async (id: string): Promise<string> => { const res = await call(r, 'GET', `/v1/ferrets/${id}`); const j = res.json as Record<string, unknown> | undefined; const o = (j?.ferret ?? j) as Record<string, unknown> | undefined; return res.status !== 200 ? `HTTP ${res.status}` : String(o?.status ?? o?.state ?? o?.phase ?? o?.lifecycle ?? 'unknown'); };
  // the ferrets' states, every second for 60 s, written as changes with the time since ready
  const timeline: Record<string, string[]> = {};
  const tl = (async (): Promise<void> => { let last: Record<string, string> = {}; for (let t = 0; t <= 60; t++) { for (const id of ids) { const st = await stateOf(id); if (last[id] !== st) { (timeline[id] ??= []).push(`${t}s:${st}`); last = { ...last, [id]: st }; } } await sleep(1000 - ((Date.now() - tReady) % 1000)); } })();
  fy(r, ['runtime', 'link', 'claude-code', '--yes', '--name', 'cw-host']);
  let clearedAt: number | undefined;
  const tries: string[] = [];
  for (const delay of [0, 1, 3, 10, 30]) {
    const wait = tReady + delay * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    const o = await call(r, 'POST', '/v1/ferrets', { folder: PROJ, harness: 'claude-code', mode: 'interactive', runtime: 'cw-host', name: `HOpen${delay}` });
    tries.push(`+${delay}s HTTP ${o.status}${o.status >= 300 ? ' ' + o.text.slice(0, 90).replace(/\s+/g, ' ') : ''}`);
    if (o.status < 300) { clearedAt = delay; break; }
  }
  if (clearedAt === undefined) hRefused += 1; else hClear.push(clearedAt);
  const first = tries[0] ?? '';
  await tl;
  const back = ids.map(id => (timeline[id] ?? []).join(' > ')).join(' | ');
  hRows.push(`H${n}: kill -9 ${at} ms into 3 ferrets working; first start after the restart: ${first}; ${clearedAt === undefined ? 'STILL REFUSED after 30 s = STOP' : first.includes('HTTP 20') ? 'accepted at once' : 'cleared at +' + clearedAt + ' s'}; tries: ${tries.join(', ')}; ferret states (time since ready): ${back} | ${clearedAt === undefined ? 'RED' : 'OK'}`);
  console.log(hRows[hRows.length - 1]);
  kill(p, 'SIGTERM'); await gone(p, 20_000); if (alive(p.pid)) kill(p, 'SIGKILL'); endTmux(r);
}
if (wantH > 0) console.log(`\nH (kill -9 at work, restart, start a ferret at once): ${wantH} rounds; refused at the first try in ${hRows.filter(x => !x.includes('accepted at once') && !x.includes('did NOT boot')).length}; cleared after: ${JSON.stringify(hClear)} s; STILL refused after 30 s: ${hRefused}`);
console.log('\nCRASH WALK COUNT (tree ' + tree + ', compiled, own throwaway homes):');
for (const [m, c] of Object.entries(counts)) console.log(`  ${m}: ${c.rounds} rounds, ${c.bad} RED${m === 'G' ? `; aimed (marker seen and signalled) ${c.aimed ?? 0}; marker still there after SIGKILL ${c.markerLeft ?? 0}; SIGTERM left a marker ${c.termLeft ?? 0}` : ''}`);
for (const [, c] of Object.entries(counts)) for (const line of c.reasons) console.log(`  RED ${line}`);
if (eRows.length > 0) console.log(`  E (recover a home broken by the base build): ${eRows.length} homes, ${eRows.filter(x => x.includes('RED')).length} RED`);
console.log(`  device: not exercised (needs a browser's key); doctor 0 counted`);
process.exit(0);

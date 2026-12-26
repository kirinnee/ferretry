/**
 * SCALE RIG (throwaway, never merged; "speed and scale" order, Dec 24): N stand-in ferrets (tmux panes running `scale-claude.sh`)
 * under a daemon that is the COMPILED `fyd` as its OWN process (SCALE_FYD), so its processor time, memory and threads are its own.
 * Rows (SCALE_ROWS, comma list): rest (idle then one in five working, 3 windows each), answers, start20 (+ long chat), profile.
 * Env: SCALE_FYD (binary), SCALE_FY (cli binary, for `fy daemon profile`), SCALE_N, SCALE_OUT, SCALE_SETTLE_MIN (5), SCALE_WINDOW_MIN (3).
 */
import { test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { confirmTalkLogin, fakeHarness } from './talk.ts';
import { startScaleDaemon } from './scale-daemon.ts';

const FYD = process.env.SCALE_FYD ?? '';
const FY = process.env.SCALE_FY ?? '';
const N = Number(process.env.SCALE_N ?? 10);
const OUT = process.env.SCALE_OUT ?? '/home/kirin/runs/scale-out';
const ROWS = (process.env.SCALE_ROWS ?? 'rest,answers').split(',');
const SETTLE_MIN = Number(process.env.SCALE_SETTLE_MIN ?? 5);
const WINDOW_MIN = Number(process.env.SCALE_WINDOW_MIN ?? 3);
const ANSWER_N = Number(process.env.SCALE_ANSWER_N ?? 200);
const CHAT_LINES = Number(process.env.SCALE_CHAT_LINES ?? 50_000);
const PROFILES = Number(process.env.SCALE_PROFILES ?? 3);
const WORK_EVERY = Number(process.env.SCALE_WORK_EVERY ?? 5); // every Nth ferret works (100 + every 10th = 10 working)
const AT_ONCE = Math.min(N, Number(process.env.SCALE_START_AT_ONCE ?? 20)); // how many start together in the start row
const CHAT_REPEAT = Number(process.env.SCALE_CHAT_REPEAT ?? 30); // asks per cell of the long-chat row
mkdirSync(OUT, { recursive: true });
const say = (line: string): void => {
  console.log(line);
  appendFileSync(join(OUT, 'log.txt'), `${new Date().toISOString()} ${line}\n`);
};
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const AT = '2026-12-02T10:00:00.000Z';
const idOf = (n: number): string => `mscl${String(n).padStart(4, '0')}-5e55c4ee`;
const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? Number.NaN : (s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] as number);
};
const r2 = (x: number): number => Math.round(x * 100) / 100;
const result: Record<string, unknown> = { N, fyd: FYD };
const save = (): void => writeFileSync(join(OUT, `result-n${N}.json`), JSON.stringify(result, null, 1));

// ---- /proc accounting (Linux) ----
const TICKS = 100; // CLK_TCK is 100 on Linux
interface Proc { pid: number; ppid: number; comm: string; ticks: number; rssKb: number; threads: number }
const readProc = (pid: number): Proc | undefined => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    const comm = stat.slice(stat.indexOf('(') + 1, close);
    const f = stat.slice(close + 2).split(' ');
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = Number(/VmRSS:\s+(\d+)/u.exec(status)?.[1] ?? 0);
    const threads = Number(/Threads:\s+(\d+)/u.exec(status)?.[1] ?? 1);
    return { pid, ppid: Number(f[1]), comm, ticks: Number(f[11]) + Number(f[12]), rssKb: rss, threads };
  } catch {
    return undefined;
  }
};
const allProcs = (): Map<number, Proc> => {
  const map = new Map<number, Proc>();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/u.test(name)) continue;
    const p = readProc(Number(name));
    if (p !== undefined) map.set(p.pid, p);
  }
  return map;
};
const mainThreadTicks = (pid: number): number => readProc(pid)?.ticks === undefined ? 0 : (() => {
  try {
    const stat = readFileSync(`/proc/${pid}/task/${pid}/stat`, 'utf8');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return Number(f[11]) + Number(f[12]);
  } catch {
    return 0;
  }
})();
interface Snap { cpuAll: number; cpuTotal: number; self: number; foreign: string[]; threadTicks: Map<string, number>; at: number; daemon: number; daemonMain: number; tmux: number; standins: number; children: number; daemonRssKb: number; threads: number; otherRssKb: number; counts: Record<string, number>; load1: number }
const snapshot = (daemonPid: number, root: string): Snap => {
  const procs = allProcs();
  let stat: number[] = [];
  try { stat = readFileSync('/proc/stat', 'utf8').split('\n')[0]?.trim().split(/\s+/u).slice(1).map(Number) ?? []; } catch { /* no /proc/stat */ }
  const cpuTotal = stat.slice(0, 8).reduce((x, y) => x + y, 0);
  const cpuAll = cpuTotal - (stat[3] ?? 0) - (stat[4] ?? 0); // all but idle and iowait
  const ownRun = (/^\/home\/kirin\/runs\/[^/]+/u.exec(process.cwd()) ?? [''])[0] as string;
  const foreign = new Set<string>();
  const snap: Snap = { cpuAll, cpuTotal, self: readProc(process.pid)?.ticks ?? 0, foreign: [], threadTicks: new Map(), at: performance.now(), daemon: 0, daemonMain: 0, tmux: 0, standins: 0, children: 0, daemonRssKb: 0, threads: 0, otherRssKb: 0, counts: { tmux: 0, standin: 0, child: 0 }, load1: Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]) };
  const under = (p: Proc): boolean => { let q: Proc | undefined = p; for (let i = 0; i < 40 && q !== undefined; i += 1) { if (q.pid === daemonPid) return true; q = procs.get(q.ppid); } return false; };
  for (const p of procs.values()) {
    if (p.pid === daemonPid) {
      try { for (const tid of readdirSync(`/proc/${daemonPid}/task`)) { const st = readFileSync(`/proc/${daemonPid}/task/${tid}/stat`, "utf8"); const f = st.slice(st.lastIndexOf(")") + 2).split(" "); const nm = st.slice(st.indexOf("(") + 1, st.lastIndexOf(")")); snap.threadTicks.set(`${tid}:${nm}`, Number(f[11]) + Number(f[12])); } } catch { /* a thread ended */ }
    }
    if (p.pid === daemonPid) { snap.daemon = p.ticks; snap.daemonMain = mainThreadTicks(daemonPid); snap.daemonRssKb = p.rssKb; snap.threads = p.threads; continue; }
    let cwd = '';
    try { cwd = readlinkSync(`/proc/${p.pid}/cwd`); } catch { /* gone */ }
    { const m = /^\/home\/kirin\/runs\/([^/]+)/u.exec(cwd); if (m !== null && (ownRun === '' || !cwd.startsWith(ownRun))) foreign.add(m[1] as string); }
    if (p.comm.startsWith('tmux') && cwd !== '' && (cwd.startsWith(root) || under(p))) { snap.tmux += p.ticks; snap.otherRssKb += p.rssKb; snap.counts.tmux = (snap.counts.tmux ?? 0) + 1; }
    else if (cwd.startsWith(join(root, 'work'))) { snap.standins += p.ticks; snap.otherRssKb += p.rssKb; snap.counts.standin = (snap.counts.standin ?? 0) + 1; }
    else if (under(p)) { snap.children += p.ticks; snap.otherRssKb += p.rssKb; snap.counts.child = (snap.counts.child ?? 0) + 1; }
  }
  snap.foreign = [...foreign].sort();
  return snap;
};
const window = (a: Snap, b: Snap): Record<string, number | Record<string, number>> => {
  const wall = (b.at - a.at) / 1000;
  const pc = (x: number, y: number): number => r2(((y - x) / TICKS / wall) * 100);
  const threads = [...b.threadTicks.entries()].map(([k, v]) => [k, pc(a.threadTicks.get(k) ?? 0, v)] as const).filter(([, v]) => v >= 0.1).sort((x, y) => y[1] - x[1]).slice(0, 12);
  const ours = (b.daemon - a.daemon) + (b.tmux - a.tmux) + (b.standins - a.standins) + (b.children - a.children) + (b.self - a.self);
  const others = Math.max(0, (b.cpuAll - a.cpuAll) - ours);
  return { systemBusyPct: r2(((b.cpuAll - a.cpuAll) / Math.max(1, b.cpuTotal - a.cpuTotal)) * 100), othersCores: r2(others / TICKS / wall), otherRuns: [...new Set([...a.foreign, ...b.foreign])] as never, threadsTop: Object.fromEntries(threads) as never, wallS: r2(wall), daemonPct: pc(a.daemon, b.daemon), daemonMainPct: pc(a.daemonMain, b.daemonMain), tmuxPct: pc(a.tmux, b.tmux), standinsPct: pc(a.standins, b.standins), childrenPct: pc(a.children, b.children), daemonRssMb: Math.round(b.daemonRssKb / 1024), threads: b.threads, otherRssMb: Math.round(b.otherRssKb / 1024), load1Start: a.load1, load1End: b.load1, tmuxProcs: b.counts.tmux ?? 0, standinProcs: b.counts.standin ?? 0, childProcs: b.counts.child ?? 0 };
};

test(
  'scale',
  async () => {
    if (FYD === '') throw new Error('SCALE_FYD (the compiled fyd) is not set');
    const harness = await fakeHarness();
    // our stand-in replaces the fake `claude` of the bad-network rig
    await copyFile(new URL('./scale-claude.sh', import.meta.url).pathname, join(harness.dir, 'claude'));
    await chmod(join(harness.dir, 'claude'), 0o755);
    say(`config: N=${N} rows=${ROWS.join('+')} cores=${navigator.hardwareConcurrency} fyd=${FYD}`);
    let root = '';
    const seed = async (home: string): Promise<void> => {
      root = join(home, '..');
      const put = async (relative: string, text: string): Promise<void> => {
        const file = join(home, relative);
        await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
        await writeFile(file, text, { mode: 0o600 });
      };
      for (let n = 1; n <= N; n += 1) {
        const work = join(home, '..', 'work', String(n));
        await mkdir(work, { recursive: true, mode: 0o700 });
        await put(`state/ferrets/${idOf(n)}/ferret.json`, `${JSON.stringify({ format: 1, id: idOf(n), name: `Sc${n}`, role: 'lead', mode: 'interactive', harness: 'claude-code', runner: 'tmux', runtime: 'claude-default', folder: work, state: 'stopped', createdAt: AT, stateAt: AT })}\n`);
        // A ferret started with a name has an owner-chosen title (details.json): the title sweep leaves it alone, as in real use.
        if (process.env.SCALE_NAMED === '1') await put(`state/ferrets/${idOf(n)}/details.json`, `${JSON.stringify({ format: 1, title: `Stand-in task ${n}`, titleSource: 'owner' })}\n`);
      }
      await put('state/ferrets/tokens.json', `${JSON.stringify({ format: 1, tokens: [] })}\n`);
      await put('config/plugins.yaml', 'work: on\nplugins:\n  git-accounts: off\n  pulls: off\n  shells: off\n  ferretry-harness: off\n');
      await put('config/runtimes.yaml', 'defaultRuntime: claude-default\nautoResume: false\n');
      await put('config/harness-claude-code.yaml', 'permissionMode: auto\nchannels: false\n');
      await put('config/logins/talk.yaml', 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:BN_TALK_TOKEN}\n');
      await put('config/profiles/plain.yaml', 'contents: []\n');
      await put('config/runtimes/claude-default.yaml', 'login: talk\nprofile: plain\n');
      // the owner's live relay stays off: the discovery relay entry is switched off in the home itself (env alone is not enough)
      await put('config/connections.yaml', 'relay:\n  - source: discovery\n    enabled: false\n');
    };
    const daemon = await harness.withPath(async () => await startScaleDaemon({ binary: FYD, path: harness.dir, seed }));
    const token = await daemon.adminToken();
    const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; text: string; ms: number }> => {
      const t = performance.now();
      const response = await fetch(`${daemon.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli', ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, text, ms: performance.now() - t };
    };
    writeFileSync(join(OUT, 'daemon.txt'), `${daemon.pid} ${daemon.home}\n`);
    say(`daemon pid ${daemon.pid} at ${daemon.url} home ${daemon.home}; sha256 of the program is recorded by the wrapper`);
    const exe = readlinkSync(`/proc/${daemon.pid}/exe`);
    say(`daemon exe: ${exe}`);
    result.daemonExe = exe;
    const startFerrets = async (ids: string[], deadline = Number.POSITIVE_INFINITY): Promise<{ readyS: number[]; wallS: number; ready: string[] }> => {
      const t0 = performance.now();
      const readyAt = new Map<string, number>();
      await harness.withPath(async () => {
        await Promise.all(ids.map(async id => await call('POST', `/v1/ferrets/${id}/resume`, {})));
        for (let wait = 0; wait < 400 && readyAt.size < ids.length && performance.now() < deadline; wait += 1) {
          for (const id of ids) {
            if (readyAt.has(id)) continue;
            const state = (JSON.parse((await call('GET', `/v1/ferrets/${id}`)).text) as { state?: string }).state;
            if (state === 'idle') readyAt.set(id, (performance.now() - t0) / 1000);
          }
          if (readyAt.size < ids.length) await sleep(300);
        }
      });
      return { readyS: [...readyAt.values()], wallS: (performance.now() - t0) / 1000, ready: [...readyAt.keys()] };
    };
    try {
      await call('PATCH', '/v1/security', { unlockOnOpen: false });
      await confirmTalkLogin(async (m, p, b) => await call(m, p, b));
      const all = Array.from({ length: N }, (_, i) => idOf(i + 1));
      const start20 = ROWS.includes('start20');
      const first = start20 ? all.slice(0, Math.max(0, N - AT_ONCE)) : all;
      // start in batches of 10 (as the owner would); the 20-at-once row starts the last 20 together later
      const tStart = performance.now();
      const upIds: string[] = [];
      const startDeadline = tStart + Number(process.env.SCALE_START_CAP_MIN ?? 6) * 60_000;
      for (let i = 0; i < first.length && performance.now() < startDeadline; i += 10) upIds.push(...(await startFerrets(first.slice(i, i + 10), startDeadline)).ready);
      result.upAfterStart = upIds.length;
      say(`up (idle) ${upIds.length} of ${first.length}; started ${first.length} of ${N} in ${r2((performance.now() - tStart) / 1000)} s`);
      result.startAllS = r2((performance.now() - tStart) / 1000);
      const listState = async (): Promise<Record<string, number>> => {
        const rows = JSON.parse((await call('GET', '/v1/ferrets')).text) as { state?: string }[] | { ferrets?: { state?: string }[] };
        const counts: Record<string, number> = {};
        for (const row of Array.isArray(rows) ? rows : (rows.ferrets ?? [])) counts[row.state ?? '?'] = (counts[row.state ?? '?'] ?? 0) + 1;
        return counts;
      };
      say(`states: ${JSON.stringify(await listState())}`);
      const windows = async (label: string, settle = true, count = 3): Promise<void> => {
        if (settle) {
          say(`${label}: settling ${SETTLE_MIN} min`);
          await sleep(SETTLE_MIN * 60_000);
        }
        const rows: Record<string, unknown>[] = [];
        for (let w = 1; w <= count; w += 1) {
          const a = snapshot(daemon.pid, root);
          let maxLoad = a.load1;
          const until = performance.now() + WINDOW_MIN * 60_000;
          while (performance.now() < until) { await sleep(15_000); maxLoad = Math.max(maxLoad, Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0])); }
          const b = snapshot(daemon.pid, root);
          const row = { ...window(a, b), loadMax: maxLoad };
          rows.push(row);
          say(`${label} window ${w}: ${JSON.stringify(row)}`);
        }
        result[label] = rows;
        save();
      };
      const profile = async (tag: string, times: number): Promise<void> => {
        for (let k = 1; k <= times; k += 1) try {
          const file = join(OUT, `profile-${N}-${tag}-${k}.json`);
          const a = snapshot(daemon.pid, root);
          const child = Bun.spawn([FY, 'daemon', 'profile', '--seconds', '60', '--json'], { env: { ...process.env, FY_HOME: daemon.home, PATH: `${harness.dir}:${process.env.PATH ?? ''}` }, stdout: 'pipe', stderr: 'pipe' });
          const [o, e] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
          await child.exited;
          const b = snapshot(daemon.pid, root);
          writeFileSync(file, o);
          if (child.exitCode !== 0 || o.trim() === '') {
            // second way: the daemon's own route (POST /v1/diagnostics/profile, then GET .../:id), the raw answer saved as it is
            const started = await call('POST', '/v1/diagnostics/profile', { seconds: 60 });
            writeFileSync(`${file}.route-start.txt`, started.text);
            const id = (JSON.parse(started.text) as { id?: string }).id;
            for (let w = 0; w < 140 && id !== undefined; w += 1) {
              await sleep(1000);
              const view = await call('GET', `/v1/diagnostics/profile/${id}`);
              if ((JSON.parse(view.text) as { state?: string }).state === 'finished') { writeFileSync(`${file}.route.json`, view.text); say(`profile ${tag} ${k}: the CLI failed (exit ${child.exitCode}); the route answered, saved ${file}.route.json`); break; }
            }
          }
          writeFileSync(join(OUT, `profile-${N}-${tag}-${k}.err.txt`), e);
          say(`profile ${tag} ${k}: exit ${child.exitCode}, report ${file}; own window ${JSON.stringify(window(a, b))}`);
        } catch (error) {
          say(`profile ${tag} ${k} FAILED: ${String(error)}`);
        }
      };
      const work = async (every: number): Promise<void> => {
        for (let n = every; n <= first.length; n += every) await harness.withPath(async () => await call('POST', `/v1/ferrets/${idOf(n)}/send`, { message: 'work on it' }));
      };
      if (ROWS.includes('count')) {
        // COUNT ROW (meleah, 26 Dec): settle, then ONE counted stretch. 'counted': back-to-back 300 s profiles (the profile window is what
        // opens the daemon's caller counter, one file per profile). 'off': a plain stretch, then (SCALE_COUNT_AFTER_PROFILE) one profile stretch.
        const settleMin = Number(process.env.SCALE_COUNT_SETTLE_MIN ?? 10);
        const totalS = Number(process.env.SCALE_COUNT_S ?? 600);
        const mode = process.env.SCALE_COUNT_PROFILE === '0' ? 'off' : 'counted';
        if (process.env.SCALE_WITH_FILE === '1') {
          const ids = upIds.length > 0 ? upIds : all;
          for (let i = 0; i < ids.length; i += 10) await Promise.all(ids.slice(i, i + 10).map(async id => await harness.withPath(async () => await call('POST', `/v1/ferrets/${id}/send`, { message: 'rest one' }))));
          say(`with file: sent 'rest one' to ${ids.length} ferrets`);
          await sleep(20_000);
          say(`states after the typed line: ${JSON.stringify(await listState())}`);
        }
        say(`count row (${mode}): settling ${settleMin} min, then ${totalS} s`);
        await sleep(settleMin * 60_000);
        const stretches: Record<string, unknown>[] = [];
        say(`states at the start of the count: ${JSON.stringify(await listState())}`);
        const stretch = async (label: string, seconds: number, withProfile: boolean): Promise<void> => {
          const a = snapshot(daemon.pid, root);
          if (!withProfile) await sleep(seconds * 1000);
          else {
            for (let left = seconds, k = 1; left > 0; k += 1) {
              const s = Math.min(300, left);
              const file = join(OUT, `profile-${N}-${label}-${k}.json`);
              const child = Bun.spawn([FY, 'daemon', 'profile', '--seconds', String(Math.max(5, s)), '--json'], { env: { ...process.env, FY_HOME: daemon.home, PATH: `${harness.dir}:${process.env.PATH ?? ''}` }, stdout: 'pipe', stderr: 'pipe' });
              const [o, e] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
              await child.exited;
              writeFileSync(file, o);
              writeFileSync(`${file}.err.txt`, e);
              say(`${label} profile ${k} of ${s} s: exit ${child.exitCode}`);
              left -= s;
            }
          }
          const b = snapshot(daemon.pid, root);
          const row = { label, seconds, withProfile, ...window(a, b) };
          stretches.push(row);
          say(`${label} stretch: ${JSON.stringify(row)}`);
          result.count = stretches;
          save();
        };
        if (mode === 'counted') await stretch('counted', totalS, true);
        else {
          await stretch('off-plain', totalS, false);
          if (process.env.SCALE_COUNT_AFTER_PROFILE === '1') await stretch('off-profile', totalS, true);
        }
      }
      if (ROWS.includes('rest')) {
        // the profile comes FIRST (order of the lead): all quiet, then about half moving, then the windows
        if (ROWS.includes('profile')) {
          say(`all quiet: settling ${SETTLE_MIN} min, then ${PROFILES} profiles of 60 s`);
          await sleep(SETTLE_MIN * 60_000);
          await profile('quiet', PROFILES);
          await windows('rest-resting', false, Number(process.env.SCALE_WINDOWS ?? 3));
        } else if (process.env.SCALE_SKIP_RESTING !== '1') await windows('rest-resting', true, Number(process.env.SCALE_WINDOWS ?? 3));
        if (N === 0 || process.env.SCALE_NO_WORK === '1') { save(); } else {
        await work(WORK_EVERY);
        say(`one in ${WORK_EVERY} working: ${JSON.stringify(await listState())}`);
        await windows('rest-working', process.env.SCALE_SKIP_RESTING === '1', Number(process.env.SCALE_WINDOWS ?? 3));
        if (ROWS.includes('profile')) {
          for (let n = 2; n <= first.length; n += 2) if (n % 5 !== 0) await harness.withPath(async () => await call('POST', `/v1/ferrets/${idOf(n)}/send`, { message: 'work on it' }));
          say(`about half moving: ${JSON.stringify(await listState())}`);
          await sleep(Math.min(3, SETTLE_MIN) * 60_000);
          await profile('moving', 1);
          await windows('rest-half-moving', false, Number(process.env.SCALE_MOVING_WINDOWS ?? 3));
        }
        }
      }
      if (ROWS.includes('answers') && N > 0) {
        const resting = (upIds.length > 0 ? upIds : all).filter(id => process.env.SCALE_NO_WORK === '1' || Number(id.slice(4, 8)) % WORK_EVERY !== 0);
        const allKinds = ['list', 'open-chat', 'send', 'board', 'agenda'] as const;
        const wanted = (process.env.SCALE_ANSWER_KINDS ?? allKinds.join(',')).split(',');
        const kinds = allKinds.filter(k => wanted.includes(k));
        const transcriptOf = (id: string): string | undefined => {
          const base = join(daemon.home, 'state', 'claude-code', 'agent-homes', id, 'projects');
          try { for (const dir of readdirSync(base)) for (const f of readdirSync(join(base, dir))) if (f.endsWith('.jsonl')) return join(base, dir, f); } catch { /* none yet */ }
          return undefined;
        };
        const paneMs: number[] = [];
        let sendSample = '';
        const times: Record<string, number[]> = Object.fromEntries(kinds.map(k => [k, [] as number[]]));
        const bad: Record<string, number> = Object.fromEntries(kinds.map(k => [k, 0]));
        const a = snapshot(daemon.pid, root);
        for (let i = 0; i < ANSWER_N; i += 1) {
          const tick = performance.now();
          const id = resting[i % resting.length] as string;
          const one = async (kind: (typeof kinds)[number]): Promise<void> => {
            const r = kind === 'list' ? await call('GET', '/v1/ferrets')
              : kind === 'open-chat' ? await call('GET', `/v1/ferrets/${id}/conversation-rows?max=10`)
              : kind === 'send' ? await harness.withPath(async () => await call('POST', `/v1/ferrets/${id}/send`, { message: `ping ${i}` }))
              : kind === 'board' ? await call('GET', '/v1/board')
              : await call('GET', '/v1/agenda/open');
            if (kind === 'send' && r.status === 200) {
              if (sendSample === '') sendSample = r.text.slice(0, 300);
              const file = transcriptOf(id);
              const sentAt = performance.now() - r.ms; // the request left now - r.ms ago
              for (let wait = 0; wait < 100 && file !== undefined; wait += 1) {
                const tail = readFileSync(file, 'utf8').slice(-4000);
                if (tail.includes(`ping ${i}`)) { paneMs.push(performance.now() - sentAt); break; }
                await sleep(50);
              }
            }
            if (r.status === 200) times[kind]?.push(r.ms); else { bad[kind] = (bad[kind] ?? 0) + 1; if ((bad[kind] ?? 0) <= 2) say(`${kind} answered ${r.status}: ${r.text.slice(0, 120)}`); }
          };
          await Promise.all(kinds.map(one));
          await sleep(Math.max(0, 1000 - (performance.now() - tick)));
        }
        const b = snapshot(daemon.pid, root);
        const table: Record<string, unknown> = {};
        for (const k of kinds) { const xs = times[k] ?? []; table[k] = { n: xs.length, notOk: bad[k], medianMs: r2(pct(xs, 0.5)), p95Ms: r2(pct(xs, 0.95)), p99Ms: r2(pct(xs, 0.99)), worstMs: r2(Math.max(...xs)) }; }
        result.answers = { table, sendUntilTextInTranscript: { n: paneMs.length, medianMs: r2(pct(paneMs, 0.5)), p95Ms: r2(pct(paneMs, 0.95)), worstMs: r2(Math.max(...paneMs)) }, sendAnswerSample: sendSample, during: window(a, b) };
        say(`answers: ${JSON.stringify(result.answers)}`);
        save();
      }
      if (ROWS.includes('question') && N > 0) try {
        // does a question still show? A resting stand-in gets the transcript record of an open AskUserQuestion (a tool call with no result):
        // time until GET /v1/ferrets/:id/question names it. Asked every 500 ms for at most 150 s.
        const id = idOf(Math.min(3, N));
        const agentHome = join(daemon.home, 'state', 'claude-code', 'agent-homes', id);
        const identity = JSON.parse(readFileSync(join(agentHome, 'conversation.json'), 'utf8')) as { id: string; cwd: string };
        const file = join(agentHome, 'projects', identity.cwd.replaceAll(/[^a-zA-Z0-9]/gu, '-'), `${identity.id}.jsonl`);
        const before = await call('GET', `/v1/ferrets/${id}/question`);
        const marker = 'Rest check: which address';
        const record = { type: 'assistant', uuid: 'restcheck-q1', parentUuid: null, sessionId: identity.id, timestamp: new Date().toISOString(), message: { id: 'msg-restcheck', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_restcheck1', name: 'AskUserQuestion', input: { questions: [{ question: marker + '?', header: 'Address', multiSelect: false, options: [{ label: 'one.example.dev', description: 'First.' }, { label: 'two.example.dev', description: 'Second.' }] }] } }] } };
        const t0 = performance.now();
        appendFileSync(file, `${JSON.stringify(record)}\n`);
        let shownAfterS: number | null = null;
        let sample = '';
        for (let wait = 0; wait < 300; wait += 1) {
          const r = await call('GET', `/v1/ferrets/${id}/question`);
          if (r.status === 200 && r.text.includes(marker)) { shownAfterS = r2((performance.now() - t0) / 1000); sample = r.text.slice(0, 300); break; }
          await sleep(500);
        }
        result.question = { ferret: id, answeredBeforeStatus: before.status, before: before.text.slice(0, 120), shownAfterS, sample, shown: shownAfterS !== null };
        say(`question check: ${JSON.stringify(result.question)}`);
        save();
      } catch (error) { say(`question check FAILED to run: ${String(error)}`); result.question = { failed: String(error) }; save(); }
      if (start20) {
        const last = all.slice(N - AT_ONCE);
        const poll: number[] = [];
        let polling = true;
        const poller = (async () => { while (polling) { const r = await call('GET', '/v1/ferrets'); if (r.status === 200) poll.push(r.ms); await sleep(500); } })();
        const a = snapshot(daemon.pid, root);
        const started = await startFerrets(last);
        polling = false;
        await poller;
        const b = snapshot(daemon.pid, root);
        result.start20 = { readyOf20: started.readyS.length, readyMedianS: r2(pct(started.readyS, 0.5)), readyP95S: r2(pct(started.readyS, 0.95)), readyEachS: started.readyS.map(r2).sort((x, y) => x - y), rssAfterMb: Math.round((readProc(daemon.pid)?.rssKb ?? 0) / 1024), readyWorstS: r2(Math.max(...started.readyS)), wallS: r2(started.wallS), listAnswersMeanwhile: { n: poll.length, medianMs: r2(pct(poll, 0.5)), p95Ms: r2(pct(poll, 0.95)), worstMs: r2(Math.max(...poll)) }, during: window(a, b) };
        say(`start20: ${JSON.stringify(result.start20)}`);
        save();
      }
      if (ROWS.includes('chat')) {
        const id = idOf(1);
        const agentHome = join(daemon.home, 'state', 'claude-code', 'agent-homes', id);
        const identity = JSON.parse(readFileSync(join(agentHome, 'conversation.json'), 'utf8')) as { id: string; cwd: string };
        const file = join(agentHome, 'projects', identity.cwd.replaceAll(/[^a-zA-Z0-9]/gu, '-'), `${identity.id}.jsonl`);
        const rssBefore = readProc(daemon.pid)?.rssKb ?? 0;
        const t0 = performance.now();
        let chunk = '';
        for (let i = 1; i <= CHAT_LINES; i += 1) {
          const role = i % 2 === 1 ? 'user' : 'assistant';
          const text = `line ${i}: the build is green and the canary holds while the owner reads this line of the ferret number ${i % 97}`;
          chunk += role === 'user'
            ? `${JSON.stringify({ type: 'user', uuid: `ch${i}`, parentUuid: null, sessionId: identity.id, timestamp: new Date(1_800_000_000_000 + i * 1000).toISOString(), message: { role: 'user', content: [{ type: 'text', text }] } })}\n`
            : `${JSON.stringify({ type: 'assistant', uuid: `ch${i}`, parentUuid: null, sessionId: identity.id, timestamp: new Date(1_800_000_000_000 + i * 1000).toISOString(), message: { id: `m${i}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } })}\n`;
          if (i % 5000 === 0) { appendFileSync(file, chunk); chunk = ''; }
        }
        if (chunk !== '') appendFileSync(file, chunk);
        say(`wrote ${CHAT_LINES} lines in ${r2((performance.now() - t0) / 1000)} s`);
        const seen = performance.now();
        let head = 0;
        for (let wait = 0; wait < 240; wait += 1) {
          const r = await call('GET', `/v1/ferrets/${id}/conversation-rows?max=1`);
          head = (JSON.parse(r.text) as { head?: { seq?: number } | null }).head?.seq ?? 0;
          if (head >= CHAT_LINES - 2) break;
          await sleep(1000);
        }
        const ingestS = r2((performance.now() - seen) / 1000);
        const c: Record<string, unknown> = { lines: CHAT_LINES, headSeqSeen: head, ingestS, rssBeforeMb: Math.round(rssBefore / 1024) };
        const stats = (xs: number[]): Record<string, number> => ({ n: xs.length, medianMs: r2(pct(xs, 0.5)), p95Ms: r2(pct(xs, 0.95)), worstMs: r2(xs.length === 0 ? Number.NaN : Math.max(...xs)) });
        const headOf = async (): Promise<number> => ((JSON.parse((await call('GET', `/v1/ferrets/${id}/conversation-rows?max=1`)).text) as { head?: { seq?: number } | null }).head?.seq ?? 0);
        // quiet look at the daemon holding the big chat (nothing asked)
        const q0 = snapshot(daemon.pid, root);
        await sleep(Number(process.env.SCALE_CHAT_QUIET_S ?? 60) * 1000);
        c.afterIngestQuiet = window(q0, snapshot(daemon.pid, root));
        const a0 = snapshot(daemon.pid, root);
        // OPEN: the newest 50 rows, asked CHAT_REPEAT times
        const opens: number[] = [];
        let firstNext: string | null = null;
        for (let r = 0; r < CHAT_REPEAT; r += 1) {
          const open = await call('GET', `/v1/ferrets/${id}/conversation-rows?max=50`);
          if (open.status === 200) opens.push(open.ms);
          if (r === 0) { c.openBytes = open.text.length; firstNext = (JSON.parse(open.text) as { next?: string | null }).next ?? null; }
        }
        c.open = stats(opens);
        // SCROLL UP: walk back page by page from the newest (each page = one ask), up to CHAT_REPEAT pages
        const backs: number[] = [];
        let next = firstNext;
        for (let k = 0; k < CHAT_REPEAT && next !== null; k += 1) {
          const back = await call('GET', `/v1/ferrets/${id}/conversation-rows?max=50&before=${next}`);
          if (back.status === 200) backs.push(back.ms); else break;
          next = (JSON.parse(back.text) as { next?: string | null }).next ?? null;
        }
        c.scrollUp = { ...stats(backs), rowsBackAfter: backs.length * 50 };
        const searchMs: number[] = [];
        for (let k = 0; k < 5; k += 1) { const search = await call('GET', `/v1/ferrets/${id}/conversation-search?q=${encodeURIComponent('line 7')}`); if (search.status === 200) searchMs.push(search.ms); else c.searchStatus = search.status; }
        c.search = stats(searchMs);
        // NEW MESSAGE: send, then wait until the new line is a row of the chat (the head moves)
        const sendMs: number[] = [];
        const untilRowMs: number[] = [];
        for (let k = 0; k < Number(process.env.SCALE_CHAT_SENDS ?? 10); k += 1) {
          const before = await headOf();
          const t = performance.now();
          const send = await harness.withPath(async () => await call('POST', `/v1/ferrets/${id}/send`, { message: `after the long chat ${k}` }));
          if (send.status === 200) sendMs.push(send.ms); else { c.sendStatus = send.status; continue; }
          for (let w = 0; w < 200; w += 1) { if ((await headOf()) > before) { untilRowMs.push(performance.now() - t); break; } await sleep(50); }
          await sleep(500);
        }
        c.send = stats(sendMs);
        c.untilNewRow = stats(untilRowMs);
        c.during = window(a0, snapshot(daemon.pid, root));
        c.rssAfterMb = Math.round((readProc(daemon.pid)?.rssKb ?? 0) / 1024);
        result.chat = c;
        say(`chat: ${JSON.stringify(c)}`);
        save();
      }
      save();
    } finally {
      const socket = `${daemon.home}/state/terminals/tmux.sock`;
      Bun.spawnSync([harness.tmux, '-S', socket, 'kill-server'], { stdout: 'ignore', stderr: 'ignore' });
      await daemon.stop();
      await harness.remove();
    }
  },
  10_800_000,
);

/**
 * QUICK-LOOK B (throwaway, never merged): N ferrets in the records of a real in-process daemon, each a pane that only waits
 * (the stand-in `claude`), for QL_MIN minutes. Samples the daemon's processor time, the answer time of GET /v1/ferrets and the
 * load of the server. With QL_SMALL_LOOK=1 the throwaway patch also runs the small look every 15 s (see looks.jsonl).
 */
import { test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { confirmTalkLogin, fakeHarness } from './talk.ts';

const OUT = process.env.QL_OUT ?? '/home/kirin/runs/ql-b';
const N = Number(process.env.QL_N ?? 100);
const MIN = Number(process.env.QL_MIN ?? 30);
const SMALL = process.env.QL_SMALL_LOOK === '1';
const MODE = process.env.QL_MODE ?? 'interactive';
mkdirSync(OUT, { recursive: true });
const say = (line: string): void => {
  console.log(line);
  appendFileSync(join(OUT, 'log.txt'), `${line}\n`);
};
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const AT = '2026-12-02T10:00:00.000Z';
const idOf = (n: number): string => `mqlb${String(n).padStart(4, '0')}-5e55c4ee`;
const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? NaN : (s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] as number);
};
const r2 = (x: number): number => Math.round(x * 100) / 100;

test(
  'quick look B',
  async () => {
    const harness = await fakeHarness();
    {
      // half of the ferrets (session id ends in an even hex digit) have a pane whose text moves every second
      const src = readFileSync(new URL("./fake-claude.sh", import.meta.url).pathname, "utf8");
      const marker = "printf 'Fake Claude ready\\n> '\n";
      if (!src.includes(marker)) throw new Error("stand-in marker not found");
      writeFileSync(join(harness.dir, "claude"), src.replace(marker, () => marker + "last=\"${sid#${sid%?}}\"\ncase \"$last\" in 0|2|4|6|8|a|c|e) ( while :; do printf 'working %s\\n' \"$(date +%s)\"; sleep 1; done ) & ;; esac\n"), { mode: 0o755 });
    }
    const registry = await realDaemonRegistry();
    const generated = (await import('../../../src/generated/surfaces.ts')) as unknown as { generated: { appVersion: string } };
    say(`config: N=${N} minutes=${MIN} smallLook=${SMALL} mode=${MODE} cores=${navigator.hardwareConcurrency}`);
    const seed = async (home: string): Promise<void> => {
      const put = async (relative: string, text: string): Promise<void> => {
        const file = join(home, relative);
        await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
        await writeFile(file, text, { mode: 0o600 });
      };
      const work = join(home, '..', 'work-ql');
      await mkdir(work, { recursive: true, mode: 0o700 });
      for (let n = 1; n <= N; n += 1) {
        await put(
          `state/ferrets/${idOf(n)}/ferret.json`,
          `${JSON.stringify({
            format: 1,
            id: idOf(n),
            name: `Ql${n}`,
            role: 'lead',
            mode: MODE,
            harness: 'claude-code',
            runner: 'tmux',
            runtime: 'claude-default',
            folder: work,
            state: 'stopped',
            createdAt: AT,
            stateAt: AT,
          })}\n`,
        );
      }
      await put('state/ferrets/tokens.json', `${JSON.stringify({ format: 1, tokens: [] })}\n`);
      await put('config/plugins.yaml', 'work: on\nplugins:\n  git-accounts: off\n  pulls: off\n  shells: off\n  ferretry-harness: off\n');
      await put('config/runtimes.yaml', 'defaultRuntime: claude-default\nautoResume: false\n');
      await put('config/harness-claude-code.yaml', 'permissionMode: auto\nchannels: false\n');
      await put('config/logins/talk.yaml', 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:BN_TALK_TOKEN}\n');
      await put('config/profiles/plain.yaml', 'contents: []\n');
      await put('config/runtimes/claude-default.yaml', 'login: talk\nprofile: plain\n');
    };
    const daemon = await harness.withPath(
      async () =>
        await startDaemon({ name: 'A', daemon: registry } as never, {
          version: generated.generated.appVersion,
          workOn: true,
          seed,
        }),
    );
    const token = await daemon.adminToken();
    const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; text: string; ms: number }> => {
      const t = performance.now();
      const response = await fetch(`${daemon.url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-ferretry-client': 'cli',
          ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      return { status: response.status, text, ms: performance.now() - t };
    };
    try {
      await call('PATCH', '/v1/security', { unlockOnOpen: false });
      await confirmTalkLogin(async (m, p, b) => await call(m, p, b));
      // start every ferret in batches of 10 through the daemon's own resume route
      let up = 0;
      const t0 = performance.now();
      for (let first = 1; first <= N; first += 10) {
        await harness.withPath(async () => {
          const batch = Array.from({ length: Math.min(10, N - first + 1) }, (_, i) => idOf(first + i));
          await Promise.all(batch.map(async id => await call('POST', `/v1/ferrets/${id}/resume`, {})));
          for (let wait = 0; wait < 150; wait += 1) {
            const states = await Promise.all(
              batch.map(async id => (JSON.parse((await call('GET', `/v1/ferrets/${id}`)).text) as { state?: string }).state),
            );
            if (states.every(s => s === 'working' || s === 'idle')) break;
            await sleep(400);
          }
        });
        up = first + 9;
        if (first % 30 === 1) say(`started ${Math.min(up, N)} of ${N} after ${Math.round((performance.now() - t0) / 1000)} s`);
      }
      // one message to each ferret, so each has a send ledger row and a queue entry (a driven ferret that Kirin wrote to)
      let sent = 0;
      for (let n = 1; n <= N; n += 1) {
        const r = await harness.withPath(async () => await call('POST', `/v1/ferrets/${idOf(n)}/send`, { message: `hello ${n}` }));
        if (r.status === 200) sent += 1;
        else if (n <= 2) say(`send ${n} answered ${r.status}: ${r.text.slice(0, 160)}`);
      }
      say(`messages sent: ${sent} of ${N}`);
      await sleep(5000);
      const list = JSON.parse((await call('GET', '/v1/ferrets')).text) as unknown;
      const rows: { state?: string }[] = Array.isArray(list) ? (list as never) : (((list as { ferrets?: never[] }).ferrets ?? []) as never);
      const counts: Record<string, number> = {};
      for (const row of rows) counts[row.state ?? '?'] = (counts[row.state ?? '?'] ?? 0) + 1;
      say(`ferrets after start: ${JSON.stringify(counts)}`);
      const sessions = await call('GET', '/v1/ferrets');
      say(`GET /v1/ferrets: status ${sessions.status}, ${sessions.text.length} bytes, ${r2(sessions.ms)} ms`);
      const tmuxPanes = Bun.spawnSync(['bash', '-c', `ls ${daemon.home}/state/terminals 2>/dev/null | head -3`]).stdout.toString().trim();
      say(`terminals folder: ${tmuxPanes.replace(/\n/g, ' ')}`);

      // the 30 minutes: every 5 s one GET /v1/ferrets; every 10 s processor time and load
      const samples = join(OUT, 'samples.jsonl');
      const tmuxPid = Number(Bun.spawnSync([harness.tmux, "-S", `${daemon.home}/state/terminals/tmux.sock`, "display-message", "-p", "#{pid}"]).stdout.toString().trim());
      const procCpu = (pid: number | "self"): number => { try { const f = readFileSync(`/proc/${pid}/stat`, "utf8"); const r = f.slice(f.lastIndexOf(")") + 2).split(" "); return (Number(r[11]) + Number(r[12])) * 10; } catch { return 0; } };
      const kidsCpu = (): number => { const f = readFileSync("/proc/self/stat", "utf8"); const r = f.slice(f.lastIndexOf(")") + 2).split(" "); return (Number(r[13]) + Number(r[14])) * 10; };
      const base0 = { self: procCpu("self"), kids: kidsCpu(), tmux: procCpu(tmuxPid) };
      say(`tmux server pid ${tmuxPid}`);
      const start = performance.now();
      let lastCpu = process.cpuUsage();
      let lastCpuAt = performance.now();
      let lastCpuSample = start;
      const answers: { t: number; ms: number; status: number }[] = [];
      const cpus: { t: number; pctOfCore: number; load1: number; rssMb: number }[] = [];
      const end = start + MIN * 60_000;
      const stracePid = process.pid;
      let straced = false;
      while (performance.now() < end) {
        const a = await call('GET', '/v1/ferrets');
        const t = (performance.now() - start) / 1000;
        answers.push({ t, ms: a.ms, status: a.status });
        appendFileSync(samples, `${JSON.stringify({ kind: 'sessions', t: r2(t), ms: r2(a.ms), status: a.status })}\n`);
        if (performance.now() - lastCpuSample >= 10_000) {
          const used = process.cpuUsage(lastCpu);
          const wall = performance.now() - lastCpuAt;
          const load1 = Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]);
          const row = {
            kind: 'cpu',
            t: r2(t),
            pctOfCore: r2(((used.user + used.system) / 1000 / wall) * 100),
            load1,
            rssMb: Math.round(process.memoryUsage.rss() / 1048576),
          };
          cpus.push(row);
          appendFileSync(samples, `${JSON.stringify(row)}\n`);
          lastCpu = process.cpuUsage();
          lastCpuAt = performance.now();
          lastCpuSample = performance.now();
        }
        // minutes 27 to 28: one minute of strace -c on this process (counts opens and reads), after the timed part
        if (!straced && MIN >= 9999 && performance.now() > end - 3 * 60_000) {
          straced = true;
          const file = join(OUT, 'strace.txt');
          const child = Bun.spawn(['strace', '-f', '-c', '-e', 'trace=openat,read,statx,newfstatat,readlink', '-p', String(stracePid), '-o', file], {
            stdout: 'ignore',
            stderr: 'ignore',
          });
          await sleep(60_000);
          child.kill('SIGINT');
          await child.exited;
          say(`strace window 60 s done: ${file}`);
        }
        await sleep(5000);
      }
      const win = (performance.now() - start) / 1000;
      const tot = { self: procCpu("self") - base0.self, kids: kidsCpu() - base0.kids, tmux: procCpu(tmuxPid) - base0.tmux };
      say(`\nWHOLE COST over ${r2(win)} s: daemon+harness ${tot.self} ms, its children ${tot.kids} ms, tmux server ${tot.tmux} ms = ${r2(((tot.self + tot.kids + tot.tmux) / 1000 / win) * 100)} % of one core (daemon ${r2((tot.self / 1000 / win) * 100)} %, children ${r2((tot.kids / 1000 / win) * 100)} %, tmux ${r2((tot.tmux / 1000 / win) * 100)} %)`);
      const ms = answers.map(x => x.ms);
      const bad = answers.filter(x => x.status !== 200).length;
      const buckets = [0, 1, 2, 3, 4, 5].map(i => {
        const from = i * (MIN / 6) * 60;
        const slice = answers.filter(x => x.t >= from && x.t < from + (MIN / 6) * 60).map(x => x.ms);
        return `${r2(from / 60)}-${r2((from + (MIN / 6) * 60) / 60)} min: n=${slice.length} median ${r2(pct(slice, 0.5))} ms, worst ${r2(Math.max(...slice))} ms`;
      });
      say(`\nFERRETS-LIST ANSWER: n=${ms.length} non-200=${bad} median ${r2(pct(ms, 0.5))} ms, p95 ${r2(pct(ms, 0.95))} ms, worst ${r2(Math.max(...ms))} ms`);
      for (const b of buckets) say(`   ${b}`);
      const cp = cpus.map(x => x.pctOfCore);
      say(`PROCESS CPU (daemon + test harness, one process): n=${cp.length} median ${r2(pct(cp, 0.5))} % of one core, p95 ${r2(pct(cp, 0.95))} %, worst ${r2(Math.max(...cp))} %`);
      const lo = cpus.map(x => x.load1);
      say(`SERVER LOAD (1 min): median ${r2(pct(lo, 0.5))}, worst ${r2(Math.max(...lo))} (32 cores); RSS ${cpus[cpus.length - 1]?.rssMb} MB`);
      writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ N, MIN, SMALL, answers: { median: pct(ms, 0.5), p95: pct(ms, 0.95), worst: Math.max(...ms) }, cpu: { median: pct(cp, 0.5), p95: pct(cp, 0.95), worst: Math.max(...cp) } }));
    } finally {
      const socket = `${daemon.home}/state/terminals/tmux.sock`;
      Bun.spawnSync([harness.tmux, '-S', socket, 'kill-server'], { stdout: 'ignore', stderr: 'ignore' });
      await daemon.stop();
      await harness.remove();
    }
  },
  3_600_000,
);

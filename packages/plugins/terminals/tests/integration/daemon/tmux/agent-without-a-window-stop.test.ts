import { describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn } from '@ferretry/kernel/host';
import { ferretSliceName } from '../../../../daemon/lib/cgroups/index.ts';
import { paneProcessHost } from '../../../../daemon/adapters/tmux/pane-process-host.ts';
import { SessionStop } from '../../../../daemon/adapters/tmux/session-stop.ts';
import { LimitsPlacement } from '../../../../daemon/adapters/cgroups/index.ts';
import { type PaneProcessHost, TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';

/**
 * THE STOP OF A FERRET WHOSE AGENT HAS NO WINDOW (every agent held over a pipe): the same rule and the same guards as in a window. The
 * first rows run on a made-up machine, the last two on this one, with real programs.
 */
const OWN = 'ferretry-agent-own-1.scope';
const OTHER = 'ferretry-agent-other-1.scope';
const at = (scope: string) => `/fleet/${scope}`;
interface Row {
  readonly pid: number;
  readonly start: number;
  readonly ppid: number;
  readonly scope: string;
  readonly argv?: string;
}
const row = (pid: number, ppid = 1, scope = at(OWN)): Row => ({ pid, ppid, scope, start: pid });
const launch = (scope: string): readonly string[] => [
  'systemd-run',
  '--user',
  '--scope',
  `--unit=${scope}`,
  '--',
  'agent',
];

function machine(rows: readonly Row[]) {
  const live = new Map(rows.map(one => [one.pid, one]));
  const signals: string[] = [];
  const said: string[] = [];
  const kept = new Map<string, string>();
  const noWindow = { code: 1, stdout: '', stderr: "can't find session: fy-own" };
  const window = { answer: noWindow };
  const below = (root: number): Row[] =>
    [...live.values()].filter(one => one.ppid === root).flatMap(one => [one, ...below(one.pid)]);
  const gone = (pid: number): void => {
    live.delete(pid);
    for (const one of [...live.values()]) if (one.ppid === pid) live.set(one.pid, { ...one, ppid: 1 });
  };
  const host = {
    startOf: async (pid: number) => live.get(pid)?.start,
    processOf: async (pid: number) => live.get(pid),
    commandOf: async (pid: number) => live.get(pid)?.argv ?? 'program',
    ownedProcess: async (pid: number, ferret: string) =>
      ferret === 'own' && live.get(pid)?.scope.startsWith('/fleet/ferretry-agent-own-') === true
        ? live.get(pid)
        : undefined,
    tree: async (root: number) => ({ kind: 'read', rows: below(root) }),
    protectedPids: async () => [99],
    scopeMembers: async (scope: string) => [...live.values()].filter(one => one.scope === at(scope)),
    signal: (pid: number, signal: string) => {
      signals.push(`${signal}:${String(pid)}`);
      gone(pid);
    },
  } as unknown as PaneProcessHost;
  const options = {
    processes: host,
    tmux: { execute: async () => window.answer },
    scopes: {
      scopeOf: async (session: string) => kept.get(session),
      recordScope: async (session: string, scope: string | undefined) =>
        void (scope === undefined ? kept.delete(session) : kept.set(session, scope)),
    },
    log: { warn: (line: string) => said.push(line) },
    treeEnd: { stepMs: 0, pollMs: 1 },
  } as never;
  const daemon = () => new SessionStop(options, async () => undefined);
  return { options, live, signals, said, kept, window, host, gone, daemon, stop: daemon() };
}
/** The port the runner of a windowless agent holds, over the terminals' own runner. */
const placementOf = (w: ReturnType<typeof machine>) =>
  new LimitsPlacement(
    {
      command: async (_ferret, command) => command,
      voice: async () => ({ kind: 'open', because: 'not asked here' }),
      voiceRoom: async () => ({ bytes: 0, cores: 1, hard: false }),
    },
    new TmuxRunner(w.options),
  );
const ended = (w: ReturnType<typeof machine>) =>
  w.signals.map(one => Number(one.split(':')[1])).toSorted((a, b) => a - b);

describe('the stop of a ferret without a window', () => {
  it('should end what the agent left in its own group, and no neighbour, no program outside and not the daemon', async () => {
    const w = machine([
      ...[row(10), row(11, 10), row(12), row(13)],
      ...[row(20, 1, at(OTHER)), row(30, 1, '/user/shell'), row(99, 10, '/daemon'), row(98, 99, '/daemon')],
    ]);
    await w.stop.agentBegan('own', 10, launch(OWN));
    await w.stop.endWithAgent('own', async () => w.gone(10));
    expect(ended(w)).toEqual([11, 12, 13]);
    expect([...w.live.keys()]).toEqual([20, 30, 99, 98]);
    expect(w.kept.size).toBe(0);
  });

  it('should end what the agent started on its way out', async () => {
    const w = machine([row(10)]);
    await w.stop.agentBegan('own', 10, launch(OWN));
    await w.stop.endWithAgent('own', async () => {
      w.live.set(14, row(14));
      w.gone(10);
    });
    expect(ended(w)).toEqual([14]);
  });

  it('should end what was noted while its shell still ran, and no program that was given the number since', async () => {
    const w = machine([
      row(10, 1, '/user/shell'),
      row(11, 10, '/user/shell'),
      row(12, 11, '/user/shell'),
      row(13, 11, '/user/shell'),
    ]);
    const port = placementOf(w);
    await port.began('own' as never, { pid: 10, command: ['agent'] });
    await port.noteStarted('own' as never);
    expect(w.signals).toEqual([]);
    // The turn is over: its shell is gone, and what that left hangs below nobody.
    w.gone(11);
    w.live.set(13, { ...row(13, 1, '/user/shell'), start: 999 });
    await port.end('own' as never, async () => w.gone(10));
    expect(ended(w)).toEqual([12]);
    expect([...w.live.keys()]).toEqual([13]);
  });

  it('should keep the same note for a ferret in a window, and its stop by name ends it', async () => {
    const w = machine([row(10, 1, '/user/shell'), row(11, 10, '/user/shell'), row(12, 11, '/user/shell')]);
    const execute = async (args: readonly string[]) => {
      if (args[0] === 'kill-session') w.gone(10);
      return { code: 0, stdout: args.at(-1) === '#{pane_pid}' ? '10\n' : '0\n', stderr: '' };
    };
    const stop = new SessionStop({ ...(w.options as object), tmux: { execute } } as never, async () => undefined);
    await stop.noteStarted('own');
    w.gone(11);
    expect([...w.live.keys()]).toEqual([10, 12]);
    await stop.stop('%1' as never, 'now', 'own');
    expect([...w.live.keys()]).toEqual([]);
    expect(ended(w)).toEqual([12]);
  });

  it('should leave the browser of the person alone and name it once', async () => {
    const w = machine([row(10), row(11, 10, '/user/app-browser-11.scope'), row(12)]);
    await w.stop.agentBegan('own', 10, launch(OWN));
    await w.stop.endWithAgent('own', async () => undefined);
    expect(ended(w)).toEqual([10, 12]);
    expect(w.said).toEqual(["Left running below fy-own: pid 11 looks like a browser of your own, not the ferret's"]);
  });

  it('should never take a number that was given out anew for the agent, nor what stands below it', async () => {
    const w = machine([row(10, 1, '/user/shell')]);
    await w.stop.agentBegan('own', 10, ['agent']);
    w.live.set(10, { ...row(10, 1, '/user/shell'), start: 999 });
    w.live.set(11, row(11, 10, '/user/shell'));
    await w.stop.endWithAgent('own', async () => undefined);
    expect(w.signals).toEqual([]);
  });

  it('should end nothing, the agent neither, and say so when the group cannot be read', async () => {
    const w = machine([row(10), row(12)]);
    await w.stop.agentBegan('own', 10, launch(OWN));
    w.host.scopeMembers = async () => {
      throw new Error('could not read the recorded scope');
    };
    const asked: number[] = [];
    const stopped = w.stop.endWithAgent('own', async () => void asked.push(10));
    await expect(stopped).rejects.toThrow('could not read the recorded scope');
    expect(asked).toEqual([]);
    expect(w.signals).toEqual([]);
  });

  it('should say which program still runs, keep the group, and end it at the second Stop', async () => {
    const w = machine([row(10), row(12)]);
    await w.stop.agentBegan('own', 10, launch(OWN));
    const signal = w.host.signal.bind(w.host);
    w.host.signal = () => undefined;
    await expect(w.stop.endWithAgent('own', async () => w.gone(10))).rejects.toThrow('pid 12 still runs');
    expect(w.kept.get('fy-own')).toBe(OWN);
    w.host.signal = signal;
    await w.stop.endWithAgent('own', async () => undefined);
    expect(ended(w)).toEqual([12]);
  });

  it('should find the group again after a restart of the daemon, with and without the agent', async () => {
    const w = machine([row(10), row(12)]);
    await w.stop.agentBegan('own', 10, launch(OWN));
    const next = w.daemon();
    await next.agentBegan('own', 10, undefined);
    await next.endWithAgent('own', async () => w.gone(10));
    expect(ended(w)).toEqual([12]);
    w.live.set(13, row(13));
    w.kept.set('fy-own', OWN);
    await w.daemon().endWithAgent('own', async () => undefined);
    expect(ended(w)).toEqual([12, 13]);
  });

  it('should not fail a start whose record cannot be written: it is said, and what stands below the agent is still ended', async () => {
    const w = machine([row(10), row(11, 10)]);
    w.host.scopeMembers = async () => [];
    w.kept.set = () => {
      throw new Error('disk full');
    };
    await w.stop.agentBegan('own', 10, launch(OWN));
    expect(w.said).toEqual(['could not keep what is needed to end all of a ferret']);
    await w.stop.endWithAgent('own', async () => w.gone(10));
    expect(ended(w)).toEqual([11]);
  });

  it('should leave the group alone when the ferret was moved to a window: a late stop of the old agent touches nothing of the new one', async () => {
    const old = 'ferretry-agent-own-0.scope';
    // 12 detached itself from the old agent; 40 and 41 are the new one's.
    const w = machine([row(10, 1, at(old)), row(11, 10, at(old)), row(12, 1, at(old)), row(40), row(41)]);
    await w.stop.agentBegan('own', 10, launch(old));
    // The move: the window's launch wrote its own group on the ferret's one record.
    await w.stop.recordScope('own', OWN);
    w.window.answer = { code: 0, stdout: '0\n', stderr: '' };
    for (const stop of [w.stop, w.daemon()]) await stop.endWithAgent('own', async () => w.gone(10));
    expect(ended(w)).toEqual([11, 12]);
    expect([...w.live.keys()]).toEqual([40, 41]);
    expect(w.kept.get('fy-own')).toBe(OWN);
  });

  it('should not take the window’s group for the old agent’s when a new daemon joins that agent again', async () => {
    const old = 'ferretry-agent-own-0.scope';
    for (const answer of [
      { code: 0, stdout: '0\n', stderr: '' },
      { code: 1, stdout: '', stderr: '' },
    ]) {
      const w = machine([row(10, 1, at(old)), row(11, 10, at(old)), row(40), row(41)]);
      w.kept.set('fy-own', OWN);
      w.window.answer = answer;
      const next = w.daemon();
      await next.agentBegan('own', 10, undefined);
      w.window.answer = { code: 0, stdout: '0\n', stderr: '' };
      await next.endWithAgent('own', async () => w.gone(10));
      expect(ended(w)).toEqual([11]);
      expect([...w.live.keys()]).toEqual([40, 41]);
      expect(w.kept.get('fy-own')).toBe(OWN);
    }
  });

  it('should leave alone the group of a new start that came while the stop was on', async () => {
    const old = 'ferretry-agent-own-0.scope';
    const w = machine([row(10, 1, at(old)), row(12, 1, at(old))]);
    await w.stop.agentBegan('own', 10, launch(old));
    await w.stop.endWithAgent('own', async () => {
      w.gone(10);
      w.live.set(40, row(40));
      await w.stop.recordScope('own', OWN);
    });
    expect(ended(w)).toEqual([12]);
    expect([...w.live.keys()]).toEqual([40]);
    expect(w.kept.get('fy-own')).toBe(OWN);
  });

  it('should take a window whose program ended for no window, and end nothing when tmux gives no answer', async () => {
    const w = machine([row(10), row(12)]);
    await w.stop.agentBegan('own', 10, launch(OWN));
    w.window.answer = { code: 1, stdout: '', stderr: '' };
    await expect(w.stop.endWithAgent('own', async () => w.gone(10))).rejects.toThrow('tmux exited 1');
    expect([...w.live.keys()]).toEqual([10, 12]);
    w.window.answer = { code: 0, stdout: '1\n', stderr: '' };
    await w.stop.endWithAgent('own', async () => w.gone(10));
    expect(ended(w)).toEqual([12]);
  });

  it('should be reached by the port that places an agent, through the runner of the windows', async () => {
    const w = machine([row(10), row(12), row(20, 1, at(OTHER))]);
    const port = placementOf(w);
    await port.began('own' as never, { pid: 10, command: launch(OWN) });
    await port.end('own' as never, async () => w.gone(10));
    expect(ended(w)).toEqual([12]);
    expect([...w.live.keys()]).toEqual([20]);
  });

  it('should only end the agent where no program can be read', async () => {
    const stop = new SessionStop({ tmux: {} } as never, async () => undefined);
    const asked: number[] = [];
    await stop.agentBegan('own', 10, undefined);
    await stop.endWithAgent('own', async () => void asked.push(10));
    expect(asked).toEqual([10]);
  });
});

const alive = async (pid: number): Promise<boolean> => {
  const stat = await readFile(`/proc/${String(pid)}/stat`, 'utf8').catch(() => '');
  return stat !== '' && !/\) [ZX] /u.test(stat);
};
/** One plain, one nohup, two setsid (the second an orphan, as a tool's short shell leaves it); then the agent waits. */
const SCENE =
  'sleep 971 & echo $!; nohup sleep 972 >/dev/null 2>&1 & echo $!; setsid sleep 973 >/dev/null 2>&1 & echo $!; ' +
  "(setsid sh -c 'echo $$ >&3; exec sleep 974' 3>&1 >/dev/null 2>&1 &); sleep 975";
const environment = Object.fromEntries(
  ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].flatMap(name =>
    process.env[name] === undefined ? [] : [[name, process.env[name]]],
  ),
) as Record<string, string>;
const manager =
  process.platform === 'linux' &&
  Bun.spawnSync(['systemctl', '--user', 'show-environment'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;

/** A real terminal server on which another session runs, as every agent in a holder of its own has one: it answers otherwise than no server does. */
async function terminals() {
  const folder = await mkdtemp(join(tmpdir(), 'fy-nowindow-'));
  const execute = async (args: readonly string[]) => {
    const child = Bun.spawn(['tmux', '-S', join(folder, 's'), '-f', '/dev/null', ...args], {
      env: { PATH: environment['PATH'] ?? '/usr/bin:/bin', HOME: folder, TERM: 'xterm' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  };
  expect((await execute(['new-session', '-d', '-s', 'fy-held', 'sleep 600'])).code).toBe(0);
  const end = async (): Promise<void> => {
    await execute(['kill-server']);
    await rm(folder, { recursive: true, force: true });
  };
  return { execute, end };
}

async function scene(ferret: string, limits: boolean) {
  const unit = `ferretry-agent-${ferret}-1.scope`;
  const wrap = ['--user', '--scope', '--quiet', '--collect', `--slice=${ferretSliceName(ferret)}`, `--unit=${unit}`];
  const command = limits
    ? ['systemd-run', ...wrap, '--property=MemoryMax=256M', '--', 'bash', '-c', SCENE]
    : ['bash', '-c', SCENE];
  const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'ignore', detached: true });
  const reader = child.stdout.getReader();
  let out = '';
  while (out.split('\n').length < 5) {
    const read = await reader.read();
    if (read.done) break;
    out += new TextDecoder().decode(read.value);
  }
  const pids = out.trim().split('\n').map(Number);
  expect(pids).toHaveLength(4);
  return { child, command, pids };
}

describe('the stop of a ferret without a window, with real programs', () => {
  for (const limits of [true, false])
    it(`should end the plain, the nohup and the setsid program, limits ${limits ? 'on' : 'off'}, and not the neighbour's`, async () => {
      if (process.platform !== 'linux' || (limits && !manager)) return console.warn('skipped: no user manager here');
      // Arrange
      const ids = [0, 1].map(() => `fytest${randomBytes(4).toString('hex')}`);
      const [own, other] = ids as [string, string];
      const a = await scene(own, limits);
      const b = await scene(other, limits);
      const tmux = await terminals();
      const stop = new SessionStop(
        {
          tmux,
          processes: paneProcessHost(bunSpawn(environment)),
          sleep: async (ms: number) => await Bun.sleep(ms),
        } as never,
        async () => undefined,
      );
      await stop.agentBegan(own, a.child.pid, a.command);
      try {
        // Act
        await stop.endWithAgent(own, async () => {
          process.kill(-a.child.pid, 'SIGTERM');
          await a.child.exited;
        });

        // Assert: without a group the one whose parent ended before stands nowhere a Stop can look (docs/ferret-limits.md).
        expect(await Promise.all(a.pids.map(alive))).toEqual([false, false, false, !limits]);
        expect(await Promise.all(b.pids.map(alive))).toEqual([true, true, true, true]);
        // The neighbour runs in a window by now: a late stop of its old agent ends that agent alone.
        expect((await tmux.execute(['new-session', '-d', '-s', `fy-${other}`, 'sleep 600'])).code).toBe(0);
        await stop.recordScope(other, limits ? `ferretry-agent-${other}-1.scope` : undefined);
        await stop.endWithAgent(other, async () => undefined);
        expect(await Promise.all(b.pids.map(alive))).toEqual([true, true, true, true]);
      } finally {
        await tmux.end();
        for (const pid of [...a.pids, ...b.pids, b.child.pid]) if (await alive(pid)) process.kill(pid, 'SIGKILL');
        if (limits)
          for (const id of ids)
            Bun.spawnSync(['systemctl', '--user', 'stop', ferretSliceName(id)], { stdout: 'ignore', stderr: 'ignore' });
      }
    }, 60_000);
});

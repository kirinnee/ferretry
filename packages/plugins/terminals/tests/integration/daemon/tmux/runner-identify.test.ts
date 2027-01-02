import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { ChildEnvironment } from '@ferretry/core-vault/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import should from 'should';
import { paneProcessHost } from '../../../../daemon/adapters/tmux/pane-process-host.ts';
import { TmuxRunner } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { BunTmuxProcess } from '../support/host-spawn.ts';
import { waitFor } from '../support/wait-for.ts';

/**
 * `TmuxRunner.identify` and `signalDescendant` over a REAL tmux server and REAL processes, on a private socket in a temp
 * directory: the owner's own tmux server and default socket are never touched, and only this test's server is killed.
 * The pane runs two background `sleep`s under its shell. Linux only: the proof reads procfs.
 */
const linux = process.platform === 'linux';
const TMUX = Bun.which('tmux');
const FERRET = ferretId('idn');
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/**
 * Whether `pid` still runs. One that has ended and waits to be cleared away (`Z`), or is being cleared away just now (`X`), does not; and
 * with `start`, a number that another process has got since does not either.
 */
async function running(pid: number, start?: string | number): Promise<boolean> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => undefined);
  if (stat === undefined) return false;
  const words = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return !['Z', 'X'].includes(words[0] ?? '') && (start === undefined || words[19] === String(start));
}

/** The kernel's own start for `pid` (field 22 of `/proc/<pid>/stat`): the oracle the runner is checked against. */
async function kernelStart(pid: number): Promise<string> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
  return stat
    .slice(stat.lastIndexOf(')') + 2)
    .split(' ')
    .at(19) as string;
}

async function pane(
  signal?: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void,
  command: readonly string[] = ['sh', '-c', 'sleep 300 & sleep 301 & wait'],
  change: (host: ReturnType<typeof paneProcessHost>) => Partial<ReturnType<typeof paneProcessHost>> = () => ({}),
) {
  if (TMUX === null) throw new Error('tmux is required for this test and was not found');
  const root = await mkdtemp(join(tmpdir(), 'fy-identify-'));
  const socket = join(root, 's');
  const tmux = new BunTmuxProcess(TMUX, socket);
  cleanups.push(async () => {
    await tmux.execute(['kill-server']);
    await rm(root, { recursive: true, force: true });
  });
  const handle = Object.freeze({ names: [] }) as unknown as ChildEnvironment;
  const spawn = bunSpawn(process.env as Record<string, string>, () => ({
    open: env => (env === handle ? { PATH: process.env['PATH'] ?? '/usr/bin:/bin' } : undefined),
    searchPathOf: () => undefined,
  }));
  const runner = new TmuxRunner({
    tmux,
    spawn,
    socketPath: socket,
    instantOf: () => 'then' as never,
    now: () => 'now' as never,
    processes: {
      ...paneProcessHost(spawn),
      ...(signal === undefined ? {} : { signal }),
      ...change(paneProcessHost(spawn)),
    },
    sleep: async ms => await Bun.sleep(ms),
    treeEnd: { stepMs: 500, pollMs: 25 },
  });
  const started = await runner.start({
    ferret: FERRET,
    command,
    cwd: fenced(root),
    env: handle,
  });
  if (!started.ok) throw new Error(`the pane did not start: ${JSON.stringify(started.error)}`);
  return {
    runner,
    tmux,
    handle: started.value.handle,
    rootPid: started.value.pid as number,
    host: paneProcessHost(spawn),
  };
}

async function sleepers(host: ReturnType<typeof paneProcessHost>, rootPid: number) {
  let found: { readonly pid: number; readonly start: string; readonly argv: string }[] = [];
  await waitFor(async () => {
    const read = await host.tree(rootPid);
    found = read.kind === 'read' ? read.rows.map(r => ({ pid: r.pid, start: String(r.start), argv: r.argv })) : [];
    return found.filter(row => row.argv.startsWith('sleep 30')).length === 2;
  }, 'the pane to run its two sleeps');
  return found;
}

describe('TmuxRunner.identify and signalDescendant over a real tmux server', () => {
  it.skipIf(!linux)(
    'should treat a process that exited (ESRCH) or is not ours (EPERM) as not delivered, and rethrow anything else',
    async () => {
      // Arrange — a real pane and real proof; only the final kill is made to fail, with the errno the kernel would give
      let code = 'ESRCH';
      const { runner, handle, host, rootPid } = await pane(() => {
        throw Object.assign(new Error(code), { code });
      });
      const target = (await sleepers(host, rootPid)).find(row => row.argv.startsWith('sleep 30'));
      if (target === undefined) throw new Error('a sleep was expected');

      // Act + Assert
      for (code of ['ESRCH', 'EPERM'])
        should(await runner.signalDescendant(handle, target.pid, target.start, 'SIGTERM', FERRET)).equal(false);
      code = 'EINVAL';
      await runner.signalDescendant(handle, target.pid, target.start, 'SIGTERM', FERRET).then(
        () => {
          throw new Error('an unexpected errno must reject');
        },
        (error: unknown) => should((error as Error).message).equal('EINVAL'),
      );
      should(await running(target.pid)).equal(true);
    },
  );

  it.skipIf(!linux)(
    'should name the pane by handle, pid and the kernel start, and prove it gone after it ends',
    async () => {
      // Arrange
      const { runner, tmux, handle, rootPid } = await pane();

      // Act
      const identity = await runner.identify(handle);

      // Assert
      should(identity).deepEqual({ handle, pid: rootPid, processStart: await kernelStart(rootPid) });
      // The server exits with its last session; a read in that instant (`server exited unexpectedly`) proves nothing, so
      // it is never `'gone'`: the proof arrives once tmux says it has no server.
      await tmux.execute(['kill-session', '-t', 'fy-idn']);
      await waitFor(async () => (await runner.identify(handle)) === 'gone', 'tmux to prove the pane gone');
    },
  );

  it.skipIf(!linux)('should signal exactly one proved descendant and leave every other process alone', async () => {
    // Arrange
    const { runner, handle, host, rootPid } = await pane();
    const [first, second] = (await sleepers(host, rootPid)).filter(row => row.argv.startsWith('sleep 30'));
    if (first === undefined || second === undefined) throw new Error('two sleeps were expected');
    const outsider = Bun.spawn(['sleep', '300'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    cleanups.push(() => void outsider.kill('SIGKILL'));
    const outsiderStart = await kernelStart(outsider.pid);

    // Act + Assert — a process outside the pane, a wrong start, the root itself and the daemon are all refused
    should(await runner.signalDescendant(handle, outsider.pid, outsiderStart, 'SIGKILL', FERRET)).equal(false);
    should(await runner.signalDescendant(handle, first.pid, String(Number(first.start) + 1), 'SIGKILL', FERRET)).equal(
      false,
    );
    should(await runner.signalDescendant(handle, rootPid, await kernelStart(rootPid), 'SIGKILL', FERRET)).equal(false);
    should(await runner.signalDescendant(handle, process.pid, await kernelStart(process.pid), 'SIGKILL', FERRET)).equal(
      false,
    );
    should(await running(outsider.pid)).equal(true);
    should(await running(first.pid)).equal(true);
    should(await running(second.pid)).equal(true);

    // Act — the proved descendant gets the signal
    should(await runner.signalDescendant(handle, first.pid, first.start, 'SIGTERM', FERRET)).equal(true);

    // Assert — only that pid ended; its sibling, the pane and the outsider are untouched
    await waitFor(async () => !(await running(first.pid, first.start)), 'the signalled process to end');
    should(await running(second.pid)).equal(true);
    should(await running(rootPid)).equal(true);
    should(await running(outsider.pid)).equal(true);
    should(await runner.signalDescendant(handle, second.pid, second.start, 'SIGKILL', FERRET)).equal(true);
    await waitFor(async () => !(await running(second.pid, second.start)), 'the SIGKILLed process to end');
    // A pid that has ended is no descendant any more.
    should(await runner.signalDescendant(handle, first.pid, first.start, 'SIGTERM', FERRET)).equal(false);
  });
});

describe('TmuxRunner.endDescendants over a real tmux server', () => {
  /** A job that ignores SIGTERM and starts a helper that does too, beside one plain job; each writes its number down. */
  const HELPER = 'trap "" TERM; while :; do sleep 0.2; done';
  const STUBBORN = `trap "" TERM; sh -c '${HELPER}' & while :; do sleep 0.2; done`;

  it.skipIf(!linux)(
    'should end a job with all it started, also one that will not hear it, and nothing beside it',
    async () => {
      // Arrange
      const { runner, handle, host, rootPid } = await pane(undefined, [
        'sh',
        '-c',
        `sh -c '${STUBBORN.replaceAll("'", `'"'"'`)}' & sleep 301 & wait`,
      ]);
      let tree: readonly {
        readonly pid: number;
        readonly ppid: number;
        readonly start: number;
        readonly argv: string;
      }[] = [];
      // By their whole command: until a shell's child has become its own command, it is a copy that bears the words of the shell.
      const jobOf = () => tree.find(row => row.ppid === rootPid && row.argv === `sh -c ${STUBBORN}`);
      const helperOf = () => tree.find(row => row.ppid === jobOf()?.pid && row.argv === `sh -c ${HELPER}`);
      const besideOf = () => tree.find(row => row.ppid === rootPid && row.argv === 'sleep 301');
      await waitFor(async () => {
        const read = await host.tree(rootPid);
        tree = read.kind === 'read' ? read.rows : [];
        // The helper hears no SIGTERM from the moment its first command runs: its words are there before it has run its `trap`.
        const deaf = tree.some(row => row.ppid === helperOf()?.pid && row.argv === 'sleep 0.2');
        return deaf && [jobOf(), besideOf()].every(row => row !== undefined);
      }, 'the job, its helper that hears nothing and the process beside them');
      const job = jobOf()!;
      const helper = helperOf()!;
      const beside = besideOf()!;
      const outsider = Bun.spawn(['sleep', '300'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
      cleanups.push(() => void outsider.kill('SIGKILL'));
      for (const each of [job, helper, beside]) should(await running(each.pid, each.start)).equal(true);

      // Act
      const left = await runner.endDescendants(
        handle,
        [
          { pid: job.pid, start: String(job.start) },
          { pid: beside.pid, start: String(beside.start + 1) },
          { pid: outsider.pid, start: await kernelStart(outsider.pid) },
          { pid: rootPid, start: await kernelStart(rootPid) },
        ],
        FERRET,
      );

      // Assert — the job is gone with its helper; a wrong start counts as gone already and is not signalled; the rest still runs.
      should(await running(job.pid, job.start)).equal(false);
      should(await running(helper.pid, helper.start)).equal(false);
      should(await running(beside.pid)).equal(true);
      should(await running(outsider.pid)).equal(true);
      should(await running(rootPid)).equal(true);
      should([...left].sort()).deepEqual([outsider.pid, rootPid].sort());
      // A process with no start is never signalled, and another ferret's name reaches nothing.
      should(await runner.endDescendants(handle, [{ pid: beside.pid }], FERRET)).deepEqual([beside.pid]);
      const target = [{ pid: beside.pid, start: String(beside.start) }];
      should(await runner.endDescendants(handle, target, 'somebody-else' as typeof FERRET)).deepEqual([beside.pid]);
      should(await running(beside.pid)).equal(true);
    },
    30_000,
  );

  const AFTER = (made: string): readonly (readonly [string, string])[] => [
    ['one command after the other', `sleep 302; touch ${made}`],
    ['one only when the other fails', `sleep 302 || touch ${made}`],
    ['a shell inside the shell', `bash -c 'sleep 302; touch ${made}'; touch ${made}`],
    ['a shell that does not hear SIGTERM', `trap "" TERM; sleep 302; touch ${made}`],
    ['a deaf shell inside one', `bash -c 'trap "" TERM; sleep 302; touch ${made}'; touch ${made}`],
    ['a shell that has words of its own for SIGTERM', `trap "true" TERM; sleep 302; touch ${made}`],
  ];
  it.skipIf(!linux).each(AFTER('MADE').map(([name], at) => [name, at] as const))(
    'should never start the next command of a job it stops: %s',
    async (_name, at) => {
      for (const order of ['shell first', 'command first']) {
        // Arrange — a real shell with work to do after the command that runs now
        const folder = await mkdtemp(join(tmpdir(), 'fy-next-'));
        cleanups.push(async () => await rm(folder, { recursive: true, force: true }));
        const made = join(folder, 'made');
        const { runner, handle, host, rootPid } = await pane(undefined, [
          'sh',
          '-c',
          'bash -c "$1" & sleep 301 & wait',
          'x',
          AFTER(made)[at]?.[1] ?? '',
        ]);
        let below: { readonly pid: number; readonly ppid: number; readonly start: string; readonly argv: string }[] =
          [];
        await waitFor(async () => {
          const read = await host.tree(rootPid);
          below = (read.kind === 'read' ? read.rows : []).map(row => ({ ...row, start: String(row.start) }));
          // With every shell above it: one that is just becoming its own command stands there without its words, and would not be stopped.
          let at = below.find(row => row.argv === 'sleep 302');
          while (at !== undefined && at.argv.includes('sleep 302') && at.ppid !== rootPid) {
            const above = at.ppid;
            at = below.find(row => row.pid === above);
          }
          return at?.argv.includes('sleep 302') === true;
        }, 'the command to run, and every shell above it');
        const targets = below.filter(row => row.pid !== rootPid && row.argv.includes('sleep 302'));
        should(targets.length).be.aboveOrEqual(2);
        if (order === 'command first') targets.reverse();

        // Act
        const left = await runner.endDescendants(
          handle,
          targets.map(({ pid, start }) => ({ pid, start })),
          FERRET,
        );

        // Assert
        should(left).deepEqual([]);
        for (const { pid, start } of targets) should(await running(pid, start)).equal(false);
        await Bun.sleep(150);
        should(await Bun.file(made).exists()).equal(false);
      }
    },
    30_000,
  );

  for (const [name, broken] of [
    ['the tree cannot be read', async () => ({ kind: 'unavailable', reason: 'made up' }) as const],
    [
      'the read of the tree throws',
      async () => {
        throw new Error('made up');
      },
    ],
  ] as const)
    it.skipIf(!linux)(`should say what ended and what still runs when ${name} after the first signal`, async () => {
      // Arrange — one job that goes at the first signal but needs a moment for it, one that hears none; every look after a signal fails
      let signalled = false;
      const { runner, handle, host, rootPid } = await pane(
        undefined,
        [
          'sh',
          '-c',
          `sh -c 'trap "sleep 0.3; exit 0" TERM; while :; do sleep 0.1; done' & sh -c 'trap "" TERM; while :; do sleep 0.2; done' & wait`,
        ],
        real => ({
          signal: (pid, signal) => {
            real.signal(pid, signal);
            signalled = true;
          },
          tree: async pid => (signalled ? await broken() : await real.tree(pid)),
        }),
      );
      let jobs: { readonly pid: number; readonly start: string; readonly argv: string }[] = [];
      await waitFor(async () => {
        const read = await host.tree(rootPid);
        const rows = read.kind === 'read' ? read.rows : [];
        jobs = rows
          .filter(row => row.ppid === rootPid && row.argv.startsWith('sh -c trap'))
          .map(row => ({ pid: row.pid, start: String(row.start), argv: row.argv }));
        // A shell's words are there before it has run its `trap`; the command after the `trap` is the sign that it stands.
        const stands = (job: (typeof jobs)[number]) =>
          rows.some(row => row.ppid === job.pid && ['sleep 0.1', 'sleep 0.2'].includes(row.argv));
        return jobs.length === 2 && jobs.every(stands);
      }, 'both jobs, each with its trap');
      const deaf = jobs.find(job => !job.argv.includes('exit 0'))!;
      const other = jobs.find(job => job.argv.includes('exit 0'))!;

      // Act
      const left = await runner.endDescendants(
        handle,
        jobs.map(({ pid, start }) => ({ pid, start })),
        FERRET,
      );

      // Assert — never an error, which would say that nothing was stopped
      should(left).deepEqual([deaf.pid]);
      should(await running(other.pid, other.start)).equal(false);
    });

  it.skipIf(!linux)('should fail when it cannot name what to end: no signal went out', async () => {
    let reads = 0;
    const { runner, handle, host, rootPid } = await pane(undefined, undefined, real => ({
      // The proof reads the tree once; the naming after it cannot.
      tree: async pid => {
        reads += 1;
        return reads > 1 ? ({ kind: 'unavailable', reason: 'made up' } as const) : await real.tree(pid);
      },
    }));
    const [first] = (await sleepers(host, rootPid)).filter(row => row.argv.startsWith('sleep 30'));
    if (first === undefined) throw new Error('a sleep was expected');
    await should(runner.endDescendants(handle, [{ pid: first.pid, start: first.start }], FERRET)).be.rejectedWith(
      /could not read what process/,
    );
    should(await running(first.pid)).equal(true);
  });

  it.skipIf(!linux)(
    'should say of a job that can no longer be read that it still runs, though its signal reached it',
    async () => {
      let signalled = false;
      const { runner, handle, host, rootPid } = await pane(undefined, undefined, real => ({
        signal: (pid, signal) => {
          real.signal(pid, signal);
          signalled = true;
        },
        processOf: async pid => {
          if (signalled) throw new Error('made up');
          return await real.processOf?.(pid);
        },
      }));
      const [first] = (await sleepers(host, rootPid)).filter(row => row.argv.startsWith('sleep 30'));
      if (first === undefined) throw new Error('a sleep was expected');

      // Act
      const left = await runner.endDescendants(handle, [{ pid: first.pid, start: first.start }], FERRET);

      // Assert — only a sure answer says that a process is gone
      should(left).deepEqual([first.pid]);
      should(await running(first.pid, first.start)).equal(false);
    },
  );

  it.skipIf(!linux)('should say which job still runs when a signal does not reach it', async () => {
    const { runner, handle, host, rootPid } = await pane(() => {});
    const [first] = (await sleepers(host, rootPid)).filter(row => row.argv.startsWith('sleep 30'));
    if (first === undefined) throw new Error('a sleep was expected');
    should(await runner.endDescendants(handle, [{ pid: first.pid, start: first.start }], FERRET)).deepEqual([
      first.pid,
    ]);
    should(await running(first.pid)).equal(true);
  });
});

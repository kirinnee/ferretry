import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { milliseconds } from '@ferretry/std';
import { afterEach, describe, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import should from 'should';
import { ProcPaneProcesses } from '../../../../daemon/adapters/cgroups/proc-pane-processes.ts';
import { ProcCgroupPlacements } from '../../../../daemon/adapters/cgroups/proc-placements.ts';
import { SpawnCgroupCommands } from '../../../../daemon/adapters/cgroups/spawn-cgroup-commands.ts';
import { busAddressOf, PanePlacementGuard } from '../../../../daemon/lib/cgroups/index.ts';

/**
 * A PANE TMUX TOOK OUT OF ITS FERRET'S GROUP, ON A REAL USER MANAGER: the pane goes back AND what it had started goes with it.
 *
 * The unit tier answers for the manager, and its made-up one accepted every child; the real one refused them all ("Process
 * migration not available on non-delegated units"), so a program from a ferret's first two seconds stayed outside the ferret's
 * memory limit for as long as it lived (measured 2026-12-28: 5 of 93 starts). Where there is no user manager this says so and passes.
 */
const manager =
  process.platform === 'linux' &&
  Bun.spawnSync(['systemctl', '--user', 'show-environment'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
const id = randomBytes(4).toString('hex');
const slice = `fytestpane${id}.slice`;
const pids: number[] = [];

afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ended by itself.
    }
  }
  if (manager) Bun.spawnSync(['systemctl', '--user', 'stop', slice], { stdout: 'ignore', stderr: 'ignore' });
});

const groupOf = async (pid: number): Promise<string> =>
  (await readFile(`/proc/${String(pid)}/cgroup`, 'utf8')).trim().split('/').at(-1) ?? '';

/** The user manager's own call, as tmux makes it for each pane. */
const manage = (...words: string[]): string =>
  Bun.spawnSync(
    [
      'busctl',
      '--user',
      'call',
      'org.freedesktop.systemd1',
      '/org/freedesktop/systemd1',
      'org.freedesktop.systemd1.Manager',
      ...words,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  ).stderr.toString();

const realGuard = (): PanePlacementGuard => {
  const clock = systemClock();
  return new PanePlacementGuard({
    placement: new ProcCgroupPlacements(),
    processes: new ProcPaneProcesses(),
    commands: new SpawnCgroupCommands(bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin' }), (ms, fn) =>
      clock.after(milliseconds(ms), fn),
    ),
    busAddress: () => busAddressOf(process.env),
    nonce: () => id,
    pause: async ms => await Bun.sleep(ms),
  });
};

describe('putting a pane back into its ferret’s group', () => {
  it('should put back a pane that tmux takes out only three seconds after it began, as on a full computer', async () => {
    if (!manager) return console.warn('skipped: no systemd --user manager on this host');
    // Arrange: the pane stands in its ferret's slice, as the launch wrapper leaves it.
    const first = `fytest-wrapped-${id}.scope`;
    const pane = Bun.spawn(
      [
        'systemd-run',
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        `--slice=${slice}`,
        `--unit=${first}`,
        '--',
        'sleep',
        '90',
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    ).pid;
    pids.push(pane);
    for (let look = 0; look < 200 && (await groupOf(pane)) !== first; look += 1) await Bun.sleep(50);
    should(await groupOf(pane)).equal(first);
    const own = `fytest-late-${id}.scope`;

    // Act: the manager comes to tmux's request when the second look is over.
    const looked = realGuard().check({ ferret: 'made-up', pid: pane, scope: first, slice, scopeFor: () => own });
    await Bun.sleep(3_000);
    const late = `tmux-spawn-late${id}.scope`;
    should(
      manage('StartTransientUnit', 'ssa(sv)a(sa(sv))', late, 'fail', '1', 'PIDs', 'au', '1', String(pane), '0'),
    ).equal('');
    for (let look = 0; look < 100 && (await groupOf(pane)) !== late; look += 1) await Bun.sleep(50);
    should(await groupOf(pane)).equal(late);

    // Assert
    should(await looked).deepEqual({ kind: 'moved', scope: own });
    should(await groupOf(pane)).equal(own);
  }, 60_000);

  it('should bring the programs it had already started along', async () => {
    if (!manager) return console.warn('skipped: no systemd --user manager on this host');
    // Arrange: a pane with two children in a group named as tmux names its own.
    const tmuxScope = `tmux-spawn-${id}.scope`;
    const pane = Bun.spawn(
      [
        'systemd-run',
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        `--unit=${tmuxScope}`,
        '--',
        'sh',
        '-c',
        'sleep 60 & sleep 60 & exec sleep 60',
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    ).pid;
    pids.push(pane);
    const children = async (): Promise<number[]> =>
      (await readFile(`/proc/${String(pane)}/task/${String(pane)}/children`, 'utf8'))
        .trim()
        .split(' ')
        .filter(Boolean)
        .map(Number);
    for (let look = 0; look < 200; look += 1) {
      if ((await groupOf(pane)) === tmuxScope && (await children()).length === 2) break;
      await Bun.sleep(50);
    }
    const started = await children();
    pids.push(...started);
    should(started).have.length(2);
    const guard = realGuard();
    const own = `fytest-pane-${id}.scope`;
    // The ferret's slice with a limit, as the daemon sets it, gone again after the test.
    should(
      manage('StartTransientUnit', 'ssa(sv)a(sa(sv))', slice, 'fail', '1', 'MemoryMax', 't', '314572800', '0'),
    ).equal('');

    // Act
    const outcome = await guard.check({
      ferret: 'made-up',
      pid: pane,
      scope: `fytest-first-${id}.scope`,
      slice,
      scopeFor: () => own,
    });

    // Assert: nothing was left behind, and the kernel says the same of each of the three.
    should(outcome).deepEqual({ kind: 'moved', scope: own });
    should(await Promise.all([pane, ...started].map(groupOf))).deepEqual([own, own, own]);
    // And the limit each of them stands under is the ferret's.
    for (const pid of [pane, ...started]) {
      const path = (await readFile(`/proc/${String(pid)}/cgroup`, 'utf8')).trim().slice('0::'.length);
      should(path.split('/').at(-2)).equal(slice);
      should((await readFile(`/sys/fs/cgroup${path}/../memory.max`, 'utf8')).trim()).equal('314572800');
    }
    console.info(
      `moved for real: the pane and ${String(started.length)} children stand under ${slice}, limit 314572800`,
    );
  }, 60_000);
});

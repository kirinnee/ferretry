import { afterAll, describe, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { LimitsPlacement } from '../../../../daemon/adapters/cgroups/index.ts';
import { hostCgroupFacts, SpawnCgroupCommands } from '../../../../daemon/adapters/cgroups/index.ts';
import {
  CgroupLaunchPlanner,
  EnforcementRuntime,
  ferretSliceName,
  probeEnforcement,
  USER_MANAGER_PROBE,
} from '../../../../daemon/lib/cgroups/index.ts';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { milliseconds } from '@ferretry/std';
import should from 'should';

/**
 * THE REAL PATH, on a Linux host with a user systemd manager: the argv Placement answers, run for real, puts the child in the ferret's
 * own slice (its `/proc/<pid>/cgroup` names it). The fleet slice is a THROWAWAY unit (the planner's own `slice` override), so
 * a real fleet's limits are never touched; it is stopped afterwards and the runtime drop-ins `set-property --runtime` wrote for
 * its two slices are deleted (nothing else: its own names, no `revert`, no reload). Where there is no user manager (a container, macOS) it
 * says so and passes: that host is the planner's `direct` answer, which the unit tests cover.
 */
const clock = systemClock();
const env = {
  PATH: process.env['PATH'] ?? '/usr/bin:/bin',
  ...pick(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'HOME']),
};
const spawn = bunSpawn(env);
const commands = new SpawnCgroupCommands(spawn, (ms, fn) => clock.after(milliseconds(ms), fn));
const slice = `fytest${randomBytes(4).toString('hex')}_fleet.slice`;

function pick(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    names.flatMap(name => (process.env[name] === undefined ? [] : [[name, process.env[name]]])),
  );
}

const manager =
  process.platform === 'linux' ? await commands.execute(USER_MANAGER_PROBE).catch(() => undefined) : undefined;

/** The runtime drop-in folders of exactly the two slices this file made: `set-property --runtime` writes them and a stop leaves them behind. */
const ownDropIns = (): readonly string[] => {
  const runtime = process.env['XDG_RUNTIME_DIR'];
  if (runtime === undefined || runtime === '') return [];
  return [slice, ferretSliceName('f-live', slice)]
    .filter(name => name.startsWith('fytest'))
    .map(name => join(runtime, 'systemd', 'user.control', `${name}.d`));
};

afterAll(async () => {
  if (manager?.code !== 0) return;
  await commands.execute(['systemctl', '--user', 'stop', slice]).catch(() => undefined);
  for (const folder of ownDropIns()) await rm(folder, { recursive: true, force: true });
});

describe('placing a child in the ferret slice on a real user manager', () => {
  it("should run the placed command inside the ferret's own slice", async () => {
    if (manager?.code !== 0) return console.warn('skipped: no systemd --user manager on this host');
    // Arrange
    const host = await hostCgroupFacts();
    const planner = new CgroupLaunchPlanner({
      limits: async () => ({}),
      host,
      commands,
      sessions: { facts: async () => ({}) },
      enforcement: new EnforcementRuntime(
        async () => await probeEnforcement(host, commands),
        () => Date.now(),
      ),
      nonce: () => randomBytes(4).toString('hex'),
      slice,
      managerEnvironment: () => pick(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']),
    });
    const subject = new LimitsPlacement(
      Object.assign(planner, { voiceRoom: async () => ({ bytes: 0, cores: 1, hard: false }) }),
      {} as never,
    );

    // Act
    const placed = await subject.place('f-live' as never, ['cat', '/proc/self/cgroup']);
    should(placed.ok).be.true();
    if (!placed.ok) return;
    const [program, ...args] = placed.value;
    const child = Bun.spawn([program as string, ...args], { env, stdout: 'pipe', stderr: 'pipe' });
    const [out] = await Promise.all([new Response(child.stdout).text(), child.exited]);

    // Assert
    should(out).containEql(ferretSliceName('f-live', slice));
  });
});

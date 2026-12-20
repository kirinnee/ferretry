/**
 * THE DAEMON'S TERMINAL PATH, as a process a throwaway systemd service runs: the production adapters (no stand-ins), a
 * private tmux socket, and the terminal port that secures the server before the first pane. Run as
 * `bun server-scope-fixture.ts <socket> <result.json>`; it prints the server and pane pids to the result file and then
 * idles until its unit is stopped, exactly as the daemon idles under `KillMode=process`.
 *
 * The `busctl` it runs is given NO bus environment, like every command the kernel spawns: that is what made the first version
 * of the move fail. The tmux clients ARE given the two manager names, as the daemon's are (`PANE_MANAGER_NAMES`), so tmux
 * makes each pane a `tmux-spawn-*.scope` that is `PartOf=` whatever unit the SERVER sits in — the thing under test.
 *
 * ═══ THE CONTROL ═══
 *
 * Only a tmux that ties a pane to its server's unit can show the regression, and not every tmux does: a `tmux` found on a
 * service's default PATH (the user manager's, not the test's) may be a distro build that moves the pane into a scope with
 * NO `PartOf=` (measured: Ubuntu's 3.4 beside the repository's 3.7b), so the pane survives a stop whatever the daemon did
 * and the test passes for the wrong reason. The test therefore hands this process its own PATH, and this process also
 * opens a CONTROL pane on a second server that is never moved: the test asserts that pane IS `PartOf=` the unit, which
 * proves the tmux in use can see the regression before anything is concluded from the moved server's pane.
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { milliseconds } from '@ferretry/std';
import {
  hostCgroupFacts,
  ProcCgroupPlacements,
  SpawnCgroupCommands,
} from '../../../../../daemon/adapters/cgroups/index.ts';
import { KernelTmuxProcess } from '../../../../../daemon/adapters/tmux/kernel-tmux-process.ts';
import { ServerScopedTmuxProcess } from '../../../../../daemon/adapters/tmux/server-scoped-tmux-process.ts';
import { busAddressOf, TmuxServerPlacement, TmuxServerScopeSlot } from '../../../../../daemon/lib/cgroups/index.ts';
import { startEmptyServerArguments } from '../../../../../daemon/lib/tmux/commands.ts';
import { TmuxController } from '../../../../../daemon/lib/tmux/controller.ts';

const [socket = '', result = ''] = process.argv.slice(2);
const controlSocket = `${socket}.control`;
const path = process.env.PATH ?? '/usr/bin:/bin';
const spawn = bunSpawn({ PATH: path });
const managerNames = Object.fromEntries(
  ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].flatMap(name =>
    process.env[name] === undefined ? [] : [[name, process.env[name]]],
  ),
);
const clock = systemClock();
const plain = new KernelTmuxProcess(bunSpawn({ PATH: path, ...managerNames }), socket);
const host = await hostCgroupFacts();
const slot = new TmuxServerScopeSlot();
const placement = new TmuxServerPlacement({
  ownCgroup: host.ownCgroup ?? '',
  serverPid: async () => await new TmuxController(plain).serverPid(),
  placement: new ProcCgroupPlacements(),
  commands: new SpawnCgroupCommands(spawn, (ms, fn) => clock.after(milliseconds(ms), fn)),
  nonce: () => randomBytes(4).toString('hex'),
  busAddress: () => busAddressOf(process.env),
  startEmptyServer: async () => (await plain.execute(startEmptyServerArguments())).code === 0,
  pause: async ms => await new Promise<void>(resolve => setTimeout(resolve, ms)),
  now: () => Date.now(),
});
slot.bind({ secure: async () => void (await placement.secure()) });
const port = new ServerScopedTmuxProcess(plain, slot);
// The control: a server nobody moves, born in this unit, with one pane.
const control = await new KernelTmuxProcess(bunSpawn({ PATH: path, ...managerNames }), controlSocket).execute([
  'new-session',
  '-d',
  '-P',
  '-F',
  '#{pane_pid}',
  '-s',
  'fycontrol',
  '--',
  'sleep',
  '900',
]);

const created = await port.execute([
  'new-session',
  '-d',
  '-P',
  '-F',
  '#{pane_pid}',
  '-s',
  'fytest',
  '--',
  'sleep',
  '900',
]);
const server = await new TmuxController(plain).serverPid();
writeFileSync(
  result,
  JSON.stringify({
    server,
    pane: Number(created.stdout.trim()),
    code: created.code,
    control: Number(control.stdout.trim()),
    controlCode: control.code,
    outcome: placement.latest(),
  }),
);
setInterval(() => undefined, 1_000_000);

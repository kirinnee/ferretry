/**
 * THE DAEMON'S TERMINAL PATH, as a process a throwaway systemd service runs: the production adapters (no stand-ins), a
 * private tmux socket, and the terminal port that secures the server before the first pane. Run as
 * `bun server-scope-fixture.ts <socket> <result.json>`; it prints the server and pane pids to the result file and then
 * idles until its unit is stopped, exactly as the daemon idles under `KillMode=process`.
 *
 * The `busctl` it runs is given NO bus environment, like every command the kernel spawns: that is what made the first version
 * of the move fail. The tmux clients ARE given the two manager names, as the daemon's are (`PANE_MANAGER_NAMES`), so tmux
 * makes each pane a `tmux-spawn-*.scope` that is `PartOf=` whatever unit the SERVER sits in — the thing under test.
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
  JSON.stringify({ server, pane: Number(created.stdout.trim()), code: created.code, outcome: placement.latest() }),
);
setInterval(() => undefined, 1_000_000);

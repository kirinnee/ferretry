import { PairedDevicesViewSchema } from '@ferretry/plugin-access/contract';
import type { PluginClient, TerminalIo, VerbHandler } from '@ferretry/kernel/manifest';
import {
  CAPABILITY_LABELS,
  joinMachines,
  MACHINE_ROUTES,
  type Machine,
  RemotesAnswerSchema,
  resolveMachine,
} from '../contract/index.ts';

/** `fy remote list|revoke`: the same list the app's Machines tab draws, at a terminal. Pure rendering plus two daemon calls. */

export interface RemoteVerbDeps {
  readonly client: Pick<PluginClient, 'call'>;
  readonly io: Pick<TerminalIo, 'out' | 'err' | 'isTty' | 'ask'>;
  /** Now, for "last seen"; supplied so a test reads the same table every time. Absent (a shell with no clock yet): the date is printed as it is. */
  readonly nowMs: () => number | undefined;
}

/** "3m ago", "2h ago", "5d ago": coarse on purpose, a table cell and not a log line. */
export function ago(thenMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.round((nowMs - thenMs) / 1_000));
  if (seconds < 60) return 'just now';
  const [value, unit] =
    seconds < 3_600
      ? [Math.floor(seconds / 60), 'm']
      : seconds < 86_400
        ? [Math.floor(seconds / 3_600), 'h']
        : [Math.floor(seconds / 86_400), 'd'];
  return `${String(value)}${unit} ago`;
}

/** The table: one row per machine, online first. Names are the machine's own words, printed as text. */
export function renderMachines(machines: readonly Machine[], nowMs: number | undefined): string {
  if (machines.length === 0)
    return 'No remote machines are registered. Open Settings > Machines in the app and choose Add machine.';
  const rows = machines.map(machine => [
    machine.name,
    machine.online ? 'online' : 'offline',
    machine.online
      ? machine.capabilities.map(name => CAPABILITY_LABELS[name]).join(', ')
      : `last seen ${nowMs === undefined ? machine.lastSeenAt : ago(Date.parse(machine.lastSeenAt), nowMs)}`,
    machine.id,
  ]);
  const header = ['NAME', 'STATE', 'CAN RUN', 'ID'];
  const widths = header.map((title, at) => Math.max(title.length, ...rows.map(row => (row[at] as string).length)));
  const line = (cells: readonly string[]): string =>
    cells
      .map((cell, at) => cell.padEnd(widths[at] as number))
      .join('  ')
      .trimEnd();
  return [line(header), ...rows.map(line)].join('\n');
}

const REVOKE_WORD = 'revoke';

export function remoteVerbs(deps: RemoteVerbDeps): {
  readonly remote: VerbHandler;
  readonly 'remote list': VerbHandler;
  readonly 'remote revoke': VerbHandler;
} {
  const { client, io } = deps;
  const machines = async (): Promise<readonly Machine[]> => {
    const registered = PairedDevicesViewSchema.parse(await client.call(MACHINE_ROUTES.registered));
    const linked = RemotesAnswerSchema.parse(await client.call(MACHINE_ROUTES.linked));
    return joinMachines(registered.devices, linked.workers);
  };
  const fail = (message: string): number => {
    io.err(`${message}\n`);
    return 1;
  };
  const list: VerbHandler = async ({ options }) => {
    const all = await machines();
    io.out(`${options.json === true ? JSON.stringify(all) : renderMachines(all, deps.nowMs())}\n`);
    return 0;
  };
  return {
    remote: list,
    'remote list': list,
    'remote revoke': async ({ args, options }) => {
      const query = args[0] ?? '';
      const match = resolveMachine(await machines(), query);
      if (match.kind === 'none')
        return fail(`No remote machine is called ${JSON.stringify(query)}. Run \`fy remote list\` to see them.`);
      if (match.kind === 'ambiguous')
        return fail(
          `More than one machine is called ${JSON.stringify(query)}: ${match.candidates.map(candidate => candidate.id).join(', ')}. Use its id.`,
        );
      const { machine } = match;
      if (options.yes !== true) {
        if (io.ask === undefined)
          return fail(
            `Revoking asks first, and this is not a terminal. Add --yes to revoke ${JSON.stringify(machine.name)}.`,
          );
        const answer = await io.ask(
          `Revoke ${JSON.stringify(machine.name)}? Its link ends and it must be registered again to return. Type ${JSON.stringify(REVOKE_WORD)} to confirm:`,
        );
        if (answer.trim() !== REVOKE_WORD)
          return fail(`Not revoked: ${JSON.stringify(machine.name)} is still registered.`);
      }
      await client.call(MACHINE_ROUTES.revoke, { params: { deviceId: machine.id } });
      io.out(`Revoked ${JSON.stringify(machine.name)}. Its link has ended.\n`);
      return 0;
    },
  };
}

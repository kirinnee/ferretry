import { afterAll } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FY_COMMAND } from './real-daemon.ts';
import { topLevelWorld } from './top-level-world.ts';

/** What the two files of a start typed in a terminal or run in a command share: the world of a top-level start, and `fy` with no ferret in its shell. */
export function terminalStartWorld(options: { readonly workOn?: boolean } = {}) {
  // The terminals outlive their daemon, as they should: ended here, before the daemon and its home go (this hook stands before the world's own).
  afterAll(async () => {
    const { home, run } = world.daemon;
    await run('owner', ['tmux', '-S', join(home, 'state/terminals/tmux.sock'), 'kill-server'], home);
  });
  const world = topLevelWorld(options);
  const { fleet } = world;
  /** A folder of its own: a ferret starts nothing in the home of the daemon. */
  const yardOf = async (): Promise<string> => {
    const yard = join(world.daemon.home, '..', 'yard');
    await mkdir(yard, { recursive: true });
    return yard;
  };
  type Row = Awaited<ReturnType<typeof fleet>>[number] & { readonly birth?: string };
  const seen = async (act: () => ReturnType<typeof world.daemon.run>) => {
    const before = new Set((await fleet()).map(row => row.id));
    const ran = await act();
    const fresh = ((await fleet()) as Row[]).filter(row => !before.has(row.id));
    return { code: ran.code, said: ran.err + ran.out, fresh };
  };
  /** `fy` as a shell with no ferret in it runs it, in the terminal of this name; what it said, and what is new in the fleet. */
  const typed = async (terminal: string | undefined, ...args: string[]) => {
    const env: Record<string, string> = terminal === undefined ? {} : { FY_TERMINAL: terminal };
    return await seen(async () => await world.daemon.run('owner', [...FY_COMMAND, ...args], await yardOf(), env));
  };
  /** A command line that runs `fy` outside the folder of the daemon. */
  const lineOf = async (line: string): Promise<string> =>
    `cd '${await yardOf()}' && FY_HOME='${world.daemon.home}' ${FY_COMMAND.map(word => `'${word}'`).join(' ')} ${line}`;
  return { world, yardOf, seen, typed, lineOf };
}

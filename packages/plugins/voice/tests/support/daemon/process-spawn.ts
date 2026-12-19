import { bunSpawn } from '@ferretry/kernel/host';
import type { ChildHandle, SpawnOptions, SpawnPort } from '@ferretry/kernel/contract';

/**
 * The kernel's real `bunSpawn` behind the `SpawnPort.start` shape, for tests that run a real child, so what a test releases
 * (`closePipes`) is what production releases. `extraEnv` is for a test box only: the daemon's real spawn port is SEALED and
 * adds nothing, so a native library needs its C++ runtime where the loader looks (a normal distribution has it; a bare Nix
 * shell does not, and a test names it here). Every pid started is recorded.
 */
export function processSpawn(
  record: { pids: number[] } = { pids: [] },
  extraEnv: Readonly<Record<string, string>> = {},
): Pick<SpawnPort, 'start'> & { pids: number[] } {
  const spawn = bunSpawn({}, undefined, {}, { PATH: process.env.PATH ?? '', ...extraEnv });
  return {
    pids: record.pids,
    start: (program: string, args: readonly string[], options?: SpawnOptions): ChildHandle => {
      const child = spawn.start(program, args, options);
      record.pids.push(child.pid);
      return child;
    },
  };
}

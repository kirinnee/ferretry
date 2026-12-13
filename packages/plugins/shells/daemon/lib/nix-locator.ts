/** Which `nix` to run, asked at every call (never remembered), so a Nix installed after the daemon started is found. */
import { seconds } from '@ferretry/std';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { nixDirectories } from './nix-locations.ts';

/** The path to run, or the bare name `nix` when nothing was found (running it then fails, and that is "not installed"). */
export type NixLocator = () => Promise<string>;

const FACT_TIMEOUT = seconds(10);

/** One environment variable's value, or `undefined` when it is unset, empty or cannot be read: never a throw. */
async function variable(spawn: KernelPorts['spawn'], name: string): Promise<string | undefined> {
  try {
    const result = await spawn.run('printenv', [name], { timeout: FACT_TIMEOUT });
    const text = result.exitCode === 0 ? result.stdout.trim() : '';
    return text === '' ? undefined : text;
  } catch {
    return undefined;
  }
}

export function nixLocator(kernel: Pick<KernelPorts, 'paths' | 'spawn'>): NixLocator {
  return async () => {
    try {
      const [xdgStateHome, user] = await Promise.all([
        variable(kernel.spawn, 'XDG_STATE_HOME'),
        variable(kernel.spawn, 'USER'),
      ]);
      const directories = nixDirectories({ home: kernel.paths.home(), xdgStateHome, user });
      return (await kernel.paths.which('nix', { directories })) ?? 'nix';
    } catch {
      return 'nix';
    }
  };
}

import type { KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { harnessFallbackDirectories } from './harness-fallback.ts';

/** How long one fact-finding command may take before its answer is "no". */
const FACT_TIMEOUT = seconds(10);

/** One finished command's trimmed standard output when it exited 0, else `undefined`: a missing or refused program is "no", never a throw. */
async function answer(
  spawn: KernelPorts['spawn'],
  program: string,
  args: readonly string[],
): Promise<string | undefined> {
  try {
    const result = await spawn.run(program, args, { timeout: FACT_TIMEOUT });
    const text = result.exitCode === 0 ? result.stdout.trim() : '';
    return text === '' ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * Where a harness's program is on this machine, for the plugins that run `which <name>` today: the daemon's own `PATH` first
 * (`kernel.paths.which`: bounded, nothing executed), then the folders an installer writes to
 * ({@link harnessFallbackDirectories}), which a daemon started by systemd or launchd never sees on its `PATH`. A copy a PERSON
 * installed into `~/.local/bin`, `~/.npm-global/bin` or `/opt/homebrew/bin` is therefore found, which a bare `which` missed.
 *
 * Only the program NAME is ever looked up; the home folder is `kernel.paths.home()` (not permission-gated, the same source the
 * Runtimes setup scan uses), and the other facts the folder list needs (`XDG_STATE_HOME`, `uname -s`) come from the system
 * programs the plugin declares in `permissions.spawn` (`printenv`, `uname`); a fact that cannot be read leaves out the
 * folders that depended on it, never throws. The plugin declares `permissions.which`.
 */
export async function whichHarness(
  kernel: Pick<KernelPorts, 'paths' | 'spawn'>,
  name: string,
): Promise<string | undefined> {
  const onPath = await kernel.paths.which(name);
  if (onPath !== undefined) return onPath;
  const [platform, xdgStateHome] = await Promise.all([
    answer(kernel.spawn, 'uname', ['-s']),
    answer(kernel.spawn, 'printenv', ['XDG_STATE_HOME']),
  ]);
  return await kernel.paths.which(name, {
    directories: harnessFallbackDirectories({
      home: kernel.paths.home(),
      platform: (platform ?? 'linux').toLowerCase(),
      xdgStateHome,
    }),
  });
}

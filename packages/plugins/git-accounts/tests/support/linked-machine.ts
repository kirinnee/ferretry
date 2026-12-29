/** A real `fyd` on a fresh home with one project, and the acts of these journeys: link it, look at `gh`, run `gh` as `fy gh` does. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type FreshDaemonOptions, startFreshDaemon } from '../../../runtimes/tests/support/fresh-daemon.ts';
import type { GhProgram } from '../../contract/index.ts';

/** Whether the machine these tests run on has a `gh` that Ferretry takes first (GitHub's own runners do). */
export const COMPUTER_HAS_GH = [
  '/usr/bin/gh',
  '/bin/gh',
  '/opt/homebrew/bin/gh',
  '/usr/local/bin/gh',
  '/home/linuxbrew/.linuxbrew/bin/gh',
  '/run/current-system/sw/bin/gh',
  '/nix/var/nix/profiles/default/bin/gh',
].some(path => existsSync(path));

/** The daemon of these options sees no `gh` of the computer, wherever the test runs. */
export const NO_GH_HERE: FreshDaemonOptions = {
  preloads: [fileURLToPath(import.meta.resolve('./no-gh-here-preload.ts'))],
};

export async function linkedMachine(options: FreshDaemonOptions = {}) {
  const daemon = await startFreshDaemon({ withoutClaude: true, ...options });
  const made = await daemon.call('POST', '/v1/projects', { kind: 'existing-folder', path: daemon.project });
  const found = (await daemon.call('GET', '/v1/projects')).json as { id: string }[];
  const id = found[0]?.id;
  if (id === undefined) throw new Error(`the project was not made: ${made.status} ${made.text}`);
  const program = async () => (await daemon.call('GET', '/v1/git-accounts/gh-program')).json as GhProgram;
  return {
    daemon,
    program,
    /** Links the project; no such account is connected, so nothing here can hold a token. */
    link: async () => await daemon.call('PUT', `/v1/projects/${id}/accounts`, { accounts: ['github-1'] }),
    gh: async (...argv: readonly string[]) =>
      (await daemon.call('POST', '/v1/git-accounts/gh/run', { argv, cwd: daemon.project })).json as {
        refused?: string;
        exitCode?: number;
        stdout?: string;
      },
    /** Looks until the state is this one, at most `ms`. */
    until: async (state: GhProgram['state'], ms: number): Promise<GhProgram> => {
      const by = Date.now() + ms;
      for (;;) {
        const now = await program();
        if (now.state === state || Date.now() > by) return now;
        await Bun.sleep(100);
      }
    },
  };
}

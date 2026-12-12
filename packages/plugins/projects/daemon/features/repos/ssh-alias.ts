import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';

/**
 * Where an SSH host alias really goes: `github-atomi` in `git@github-atomi:Org/repo.git` is a name in `~/.ssh/config`
 * whose `HostName` is `github.com`. `null` when it cannot be told (ssh missing, failed, timed out, printed no host).
 */
export type HostOf = (alias: string) => Promise<string | null>;

/** How long one `ssh -G` may take. It reads a config file and connects to nothing, so this is generous. */
const ASK_LIMIT_MS = 10_000;

/** The `hostname` line of `ssh -G` output, or `null`. The key is case-insensitive in ssh's own output. */
export const hostnameOfSshConfig = (output: string): string | null => {
  const line = output.split('\n').find(entry => /^hostname\s/iu.test(entry.trim()));
  const host = line?.trim().slice('hostname'.length).trim().toLowerCase();
  return host === undefined || host === '' ? null : host;
};

/**
 * Asks `ssh -G <alias>` (prints the resolved config, connects to nothing). The alias comes from
 * `parseGitRemote`, which only accepts a name that starts with a letter or digit, so it can never read as an option.
 */
export const sshHostOf =
  (spawn: Pick<SpawnPort, 'run'>): HostOf =>
  async alias => {
    try {
      const done = await spawn.run('ssh', ['-G', alias], { timeout: milliseconds(ASK_LIMIT_MS) });
      return done.exitCode === 0 ? hostnameOfSshConfig(done.stdout) : null;
    } catch {
      return null;
    }
  };

/** Asks once per distinct alias: a scan of 95 checkouts across 4 aliases runs `ssh -G` 4 times. */
export const onceEach = (hostOf: HostOf): HostOf => {
  const asked = new Map<string, Promise<string | null>>();
  return alias => {
    const known = asked.get(alias);
    if (known !== undefined) return known;
    const answer = hostOf(alias);
    asked.set(alias, answer);
    return answer;
  };
};

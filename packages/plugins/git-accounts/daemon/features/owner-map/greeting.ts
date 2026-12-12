/**
 * What `ssh` says when asked who a GitHub host signs in as. Pure and total: any text gives an answer, never a throw.
 *
 * `ssh -T git@<host>` prints `Hi <login>! You've successfully authenticated, but GitHub does not provide shell access.`
 * and exits 1 (that exit is a success here). `ssh -G <host>` prints the settings it would use, one `key value` per line,
 * and connects to nothing.
 */
import type { SpawnResult } from '@ferretry/kernel/contract';
import type { OwnerProblem } from '../../../contract/index.ts';

export type Greeting =
  | { readonly kind: 'login'; readonly login: string }
  | { readonly kind: 'problem'; readonly problem: OwnerProblem };

const problem = (code: OwnerProblem['code'], message: string): Greeting => ({
  kind: 'problem',
  problem: { code, message },
});

/** A GitHub login: letters, digits and hyphens, at most 39 (bots end in `[bot]`, which never signs in over SSH). */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u;

/** Reads the answer of `ssh -T -o BatchMode=yes git@<host>`. */
export function readGreeting(result: SpawnResult): Greeting {
  const text = `${result.stdout}\n${result.stderr}`;
  const hello = /^Hi (\S+?)!/mu.exec(text);
  if (hello !== null) {
    const name = hello[1] ?? '';
    if (LOGIN.test(name)) return { kind: 'login', login: name };
    // A deploy key greets as `Hi owner/repo!`: it belongs to one repository, not to a person.
    if (name.includes('/'))
      return problem('deploy_key', 'This key opens one repository only, so it cannot say who you are on GitHub.');
    return problem('unclear', 'GitHub answered, but not with a name I could read.');
  }
  if (result.exitCode === null)
    return problem('timed_out', 'GitHub did not answer in time. Pick the account below instead.');
  if (/host key verification failed|remote host identification has changed/iu.test(text))
    return problem('host_key', 'This computer does not know GitHub’s host key yet. Pick the account below instead.');
  if (/passphrase|enter passphrase/iu.test(text))
    return problem('needs_passphrase', 'The key needs your passphrase. Pick the account below instead.');
  if (
    /could not resolve hostname|connection (?:timed out|refused)|network is unreachable|no route to host/iu.test(text)
  )
    return problem('unreachable', 'GitHub could not be reached. Check the network, or pick the account below.');
  if (/permission denied/iu.test(text))
    return problem('denied', 'GitHub did not accept the key for this host. Pick the account below instead.');
  return problem('unclear', 'Could not tell who this key is. Pick the account below instead.');
}

/** The GitHub host names an alias may resolve to. Anything else is not asked. */
const GITHUB_HOSTNAMES: ReadonlySet<string> = new Set(['github.com', 'ssh.github.com']);

/** Reads the answer of `ssh -G <host>`: the host name it resolves to, lower case, or `undefined`. */
export function resolvedHostname(output: string): string | undefined {
  const line = output.split('\n').find(entry => entry.toLowerCase().startsWith('hostname '));
  const name = line?.slice('hostname '.length).trim().toLowerCase();
  return name === undefined || name === '' ? undefined : name;
}

export const isGithubHostname = (name: string | undefined): boolean => name !== undefined && GITHUB_HOSTNAMES.has(name);

export const notGithub: Greeting = problem('not_github', 'This host is not GitHub, so it is not asked.');

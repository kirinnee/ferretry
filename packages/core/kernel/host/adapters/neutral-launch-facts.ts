/**
 * `kernel.hostFacts.neutralLaunch()` on the real machine: what the MCP neutral launch (docs/mcp-scopes.md › The neutral launch)
 * needs from the DAEMON'S own machine so the entry it writes asks nothing of the harness at run time: the absolute `env`, and the
 * daemon's own value of each ordinary variable. The kernel reads them by name from its own environment; no plugin reads it.
 */
import { access, constants, stat } from 'node:fs/promises';
import type { HostNeutralLaunch } from '../../contract/ports.ts';

/** Where `env` lives: `/usr/bin/env` is POSIX's own answer, `/bin/env` where a system keeps it there. Fixed, never a PATH search. */
export const ENV_PROGRAMS: readonly string[] = ['/usr/bin/env', '/bin/env'];

/** The ordinary variables a riding server may inherit (when set): who runs it, the locale, the network settings. Nothing else. */
export const ORDINARY_VARIABLES: readonly string[] = [
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
];

/** Whether a path is a file this process may run (links followed: `/usr/bin/env` is one on some systems). */
export async function runnableFile(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface NeutralLaunchFactsOptions {
  /** The process environment; a suite passes its own. Default: the process's. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Whether a path can be run. Default: a regular file with the execute bit. */
  readonly runnable?: (path: string) => Promise<boolean>;
}

/** `env` is looked for once, on the first ask (the daemon's first launch); the variables are read each time, as the daemon holds them then. */
export function neutralLaunchFactsFor(options: NeutralLaunchFactsOptions = {}): () => Promise<HostNeutralLaunch> {
  const environment = options.environment ?? process.env;
  const runnable = options.runnable ?? runnableFile;
  let found: Promise<string | undefined> | undefined;
  const findEnv = async (): Promise<string | undefined> => {
    for (const path of ENV_PROGRAMS) if (await runnable(path)) return path;
    return undefined;
  };
  return async () => {
    found ??= findEnv();
    const envProgram = await found;
    const ordinary: Record<string, string> = {};
    for (const name of ORDINARY_VARIABLES) {
      const value = environment[name];
      if (typeof value === 'string' && value !== '') ordinary[name] = value;
    }
    return Object.freeze({ ...(envProgram === undefined ? {} : { envProgram }), ordinary: Object.freeze(ordinary) });
  };
}

/** What a host that was never told how to decide holds: no `env`, so a neutral launch is refused rather than started some other way. */
export const UNDECIDED_NEUTRAL_LAUNCH = async (): Promise<HostNeutralLaunch> => Object.freeze({ ordinary: {} });

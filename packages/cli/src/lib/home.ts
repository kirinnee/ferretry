import { isAbsolute, join } from 'node:path';
import { DAEMON_RUN_FILE, withoutTrailingSlashes } from '@ferretry/kernel/contract';

/** The daemon's home: `FY_HOME` when the operator pinned one, else `~/.<product>`. Pure. */
export function resolveHome(userHome: string, fyHome: string | undefined, product: string): string {
  if (!isAbsolute(userHome)) throw new Error('the user home directory is not an absolute path');
  if (fyHome === undefined || fyHome.trim() === '') return join(userHome, `.${product}`);
  if (!isAbsolute(fyHome.trim())) throw new Error('FY_HOME must be an absolute path');
  return withoutTrailingSlashes(fyHome.trim());
}

/**
 * The home the operator NAMED: `home` (as {@link resolveHome} spelled it) when `FY_HOME` is present and not blank,
 * else `undefined` for the default `~/.<product>`. Only a named home is refused the well-known port when its daemon
 * is not up (`resolveDaemonUrl`).
 */
export const explicitHome = (
  environment: { readonly FY_HOME?: string | undefined },
  home: string,
): string | undefined => ((environment.FY_HOME?.trim() ?? '') === '' ? undefined : home);

/** Where Gate keeps the admin token (§7.1 `state/gate/admin-token`). */
export const adminTokenPath = (home: string): string => join(home, 'state', 'gate', 'admin-token');

/** Where the kernel records the listener it bound (`run/daemon.json`), the one daemon document this client reads. */
export const daemonRunPath = (home: string): string => join(home, DAEMON_RUN_FILE);

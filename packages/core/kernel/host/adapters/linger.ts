import { access } from 'node:fs/promises';
import { userInfo } from 'node:os';

/**
 * WHETHER SYSTEMD KEEPS THIS USER'S SERVICES RUNNING AFTER A LOGOUT ("linger"). A user unit such as the daemon's runs only
 * while the user is logged in, unless linger is on; with it on, the unit also starts at boot. systemd records the setting
 * as an empty file `/var/lib/systemd/linger/<user>` (the folder itself may be missing until linger is first set), so it is READ here and nothing is launched to find out. Setup never
 * turns it on by itself: it needs the owner's password, so the doctor names the one command instead (docs/remotes.md).
 */
export const LINGER_FOLDER = '/var/lib/systemd/linger';

/** systemd creates this folder only when it is the running init (sd_booted()); it is independent of the linger folder. */
const SYSTEMD_RUNTIME_FOLDER = '/run/systemd/system';

/** What the host says about linger for this user. `undefined`: it could not be asked (no systemd, an unknown user). */
export interface LingerHost {
  readonly platform: string;
  /** The account the daemon runs as; `undefined` when the host cannot say. */
  readonly user: () => string | undefined;
  /** Whether a path exists; any failure other than "absent" is a thrown error, which reads as "could not be asked". */
  readonly exists: (path: string) => Promise<boolean>;
  /** Whether systemd is the running init (sd_booted(): `/run/systemd/system` exists); without it there is nothing to tell. */
  readonly systemdRunning: () => Promise<boolean>;
}

const present = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
};

/** The account this process runs as; `undefined` when the host has no passwd entry for it. */
export function currentUser(info: () => { readonly username: string } = userInfo): string | undefined {
  try {
    return info().username;
  } catch {
    return undefined;
  }
}

/** This process on this machine. */
export const THIS_LINGER_HOST: LingerHost = {
  platform: process.platform,
  user: () => currentUser(),
  exists: present,
  systemdRunning: () => present(SYSTEMD_RUNTIME_FOLDER),
};

/** `true`/`false` on a running systemd; `undefined` on any other host, for an unknown user, or when the read failed. */
export async function readLinger(host: LingerHost = THIS_LINGER_HOST): Promise<boolean | undefined> {
  if (host.platform !== 'linux') return undefined;
  const user = host.user();
  // A user name is a path segment: refuse anything that could leave the folder.
  if (user === undefined || !/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u.test(user)) return undefined;
  try {
    if (!(await host.systemdRunning())) return undefined;
    // The linger folder may not exist until linger is first configured (RHEL 8): on systemd an absent marker means off.
    return await host.exists(`${LINGER_FOLDER}/${user}`);
  } catch {
    return undefined;
  }
}
